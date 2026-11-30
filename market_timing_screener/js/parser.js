/* global window, module, XLSX */
(function (root) {
  'use strict';

  function parseDateCell(raw) {
    if (raw == null || raw === '') return null;
    if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
      return raw.toISOString().slice(0, 10);
    }
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 20000 && raw < 80000) {
      // Excel serial date (days since 1899-12-30)
      const utc = new Date(Math.round((raw - 25569) * 86400 * 1000));
      if (!Number.isNaN(utc.getTime())) return utc.toISOString().slice(0, 10);
    }
    const s = String(raw).trim();
    if (!s) return null;

    // YYYY-MM-DD or YYYY/MM/DD
    const iso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (iso) {
      return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
    }
    // DD/MM/YYYY or DD-MM-YYYY (French / Bloomberg EU)
    const eu = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (eu) {
      const a = Number(eu[1]);
      const b = Number(eu[2]);
      const y = eu[3];
      // If first > 12 it is definitely DD/MM/YYYY; default to DD/MM/YYYY for European desk
      const day = a > 12 ? a : (b > 12 ? b : a);
      const month = a > 12 ? b : (b > 12 ? a : b);
      return `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
    const parsed = new Date(s);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString().slice(0, 10);
    }
    return null;
  }

  function parseNumericCell(raw) {
    if (raw == null || raw === '') return null;
    if (typeof raw === 'number') {
      return Number.isFinite(raw) ? raw : null;
    }
    const s = String(raw).trim();
    if (!s || s.startsWith('#') || /^n\/?a$/i.test(s) || s === '-' || s === '--') {
      return null;
    }
    // Handle French comma decimals when there is no dot, or strip spaces
    const cleaned = s.replace(/\s+/g, '').replace(/,/g, '.');
    const v = Number(cleaned);
    return Number.isFinite(v) ? v : null;
  }

  /**
   * Convert a 2D array (rows from SheetJS) into { dates: [], cols: { header: [] } }.
   * Automatically finds the header row containing "Date".
   */
  function extractTableFromRows(rows) {
    if (!rows || !rows.length) return { dates: [], cols: {} };

    let headerRowIdx = -1;
    let dateColIdx = 0;

    for (let r = 0; r < Math.min(rows.length, 15); r++) {
      const row = rows[r] || [];
      for (let c = 0; c < row.length; c++) {
        const cell = String(row[c] || '').trim().toUpperCase();
        if (cell === 'DATE' || cell === 'DATES' || cell === 'TIME') {
          headerRowIdx = r;
          dateColIdx = c;
          break;
        }
      }
      if (headerRowIdx >= 0) break;
    }

    if (headerRowIdx < 0) {
      // Fallback: assume row 0 is header and col 0 is Date
      headerRowIdx = 0;
      dateColIdx = 0;
    }

    const headers = (rows[headerRowIdx] || []).map((h) => String(h || '').trim());
    const dateMap = new Map(); // dateStr -> { colName: value }

    for (let r = headerRowIdx + 1; r < rows.length; r++) {
      const row = rows[r];
      if (!row || !row.length) continue;
      const d = parseDateCell(row[dateColIdx]);
      if (!d) continue;
      const entry = dateMap.get(d) || {};
      for (let c = 0; c < headers.length; c++) {
        if (c === dateColIdx || !headers[c]) continue;
        const val = parseNumericCell(row[c]);
        if (val != null) {
          entry[headers[c]] = val;
        }
      }
      dateMap.set(d, entry);
    }

    const sortedDates = Array.from(dateMap.keys()).sort();
    const cols = {};
    for (let c = 0; c < headers.length; c++) {
      if (c === dateColIdx || !headers[c]) continue;
      const h = headers[c];
      cols[h] = sortedDates.map((d) => {
        const e = dateMap.get(d);
        return e && e[h] != null ? e[h] : null;
      });
    }

    return { dates: sortedDates, cols };
  }

  function alignSeriesToMasterDates(masterDates, srcDates, srcValues) {
    const idxMap = new Map();
    for (let i = 0; i < srcDates.length; i++) {
      if (srcValues[i] != null) idxMap.set(srcDates[i], srcValues[i]);
    }
    const out = new Array(masterDates.length).fill(null);
    let lastVal = null;
    for (let i = 0; i < masterDates.length; i++) {
      const d = masterDates[i];
      if (idxMap.has(d)) {
        lastVal = idxMap.get(d);
        out[i] = lastVal;
      } else if (lastVal != null) {
        // Forward-fill holiday mismatches between US & Europe calendars
        out[i] = lastVal;
      }
    }
    return out;
  }

  /**
   * Parse a SheetJS Workbook into the normalized MTS dataset format.
   */
  function parseWorkbook(workbook, fileName, Config) {
    const sheetNames = workbook.SheetNames || [];
    const findSheet = (target) => sheetNames.find((s) => s.trim().toUpperCase() === target);

    const pricesSheetName = findSheet('PRICES') || sheetNames.find((s) => s.trim().toUpperCase() !== 'GUIDE_TICKERS') || sheetNames[0];
    const macroSheetName = findSheet('MACRO');
    const breadthSheetName = findSheet('BREADTH');

    const toRows = (name) => {
      if (!name || !workbook.Sheets[name]) return [];
      return XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, raw: true, defval: null });
    };

    const priceTbl = extractTableFromRows(toRows(pricesSheetName));
    const macroTbl = macroSheetName ? extractTableFromRows(toRows(macroSheetName)) : { dates: [], cols: {} };
    const breadthTbl = breadthSheetName ? extractTableFromRows(toRows(breadthSheetName)) : { dates: [], cols: {} };

    // Master date axis = union of all price dates (sorted)
    const masterDates = priceTbl.dates;
    if (!masterDates.length) {
      throw new Error('Aucune date valide trouvée dans le fichier. Vérifiez que la colonne "Date" est bien présente.');
    }

    const prices = {};
    const macro = {};
    const breadth = {};
    const matchedAssets = [];
    const unmatchedColumns = [];

    const macroKeys = new Set(Config.MACRO_SERIES.map((m) => m.key));
    const assetIds = new Set(Config.UNIVERSE.map((a) => a.id));

    // Process PRICES sheet (also supports single-sheet CSV containing macro or breadth columns)
    for (const [rawCol, values] of Object.entries(priceTbl.cols)) {
      const norm = Config.normalizeHeader(rawCol);

      // Check breadth pattern in single-sheet CSV: e.g. "SPX_GT20" or "SPX > MM20"
      const bMatch = norm.match(/^([A-Z0-9_]+)\s*(?:_|>|GT)\s*(?:MM)?(20|50)$/);
      if (bMatch) {
        const targetId = Config.COLUMN_LOOKUP[bMatch[1]];
        if (targetId && assetIds.has(targetId)) {
          breadth[targetId] = breadth[targetId] || {};
          breadth[targetId]['gt' + bMatch[2]] = alignSeriesToMasterDates(masterDates, priceTbl.dates, values);
          continue;
        }
      }

      const mapped = Config.COLUMN_LOOKUP[norm];
      if (mapped && assetIds.has(mapped)) {
        prices[mapped] = alignSeriesToMasterDates(masterDates, priceTbl.dates, values);
        matchedAssets.push(mapped);
      } else if (mapped && macroKeys.has(mapped)) {
        macro[mapped] = alignSeriesToMasterDates(masterDates, priceTbl.dates, values);
      } else {
        unmatchedColumns.push(rawCol);
      }
    }

    // Process MACRO sheet
    for (const [rawCol, values] of Object.entries(macroTbl.cols)) {
      const norm = Config.normalizeHeader(rawCol);
      const mapped = Config.COLUMN_LOOKUP[norm];
      if (mapped && macroKeys.has(mapped)) {
        macro[mapped] = alignSeriesToMasterDates(masterDates, macroTbl.dates, values);
      }
    }

    // Process BREADTH sheet (columns like "SPX_GT20", "SPX_GT50", "SXXP_GT20", "SX5P_GT50")
    for (const [rawCol, values] of Object.entries(breadthTbl.cols)) {
      const norm = Config.normalizeHeader(rawCol);
      const m = norm.match(/^(.+?)(?:_|\s+)(?:GT|MM|PCT_GT_?)(20|50)$/);
      if (m) {
        const targetId = Config.COLUMN_LOOKUP[Config.normalizeHeader(m[1])];
        if (targetId && assetIds.has(targetId)) {
          breadth[targetId] = breadth[targetId] || {};
          breadth[targetId]['gt' + m[2]] = alignSeriesToMasterDates(masterDates, breadthTbl.dates, values);
        }
      }
    }

    if (!matchedAssets.length) {
      throw new Error(
        'Aucune colonne d\'indice ou de secteur GICS reconnue. Utilisez les tickers du template Bloomberg (ex: SPX Index, SX5P Index, S5INFT Index, MXEU0IT Index).'
      );
    }

    return {
      sourceName: fileName || 'Fichier Bloomberg importé',
      isDemo: false,
      dates: masterDates,
      prices,
      macro,
      breadth,
      meta: {
        matchedAssetsCount: matchedAssets.length,
        macroCount: Object.keys(macro).length,
        breadthCount: Object.keys(breadth).length,
        unmatchedColumns,
      },
    };
  }

  async function parseFile(file, Config) {
    if (typeof XLSX === 'undefined') {
      throw new Error('La librairie SheetJS (XLSX) n\'est pas chargée. Vérifiez votre connexion internet pour le CDN.');
    }
    const buf = await file.arrayBuffer();
    const workbook = XLSX.read(buf, { type: 'array', cellDates: true });
    return parseWorkbook(workbook, file.name, Config);
  }

  const MTSParser = {
    parseDateCell,
    parseNumericCell,
    extractTableFromRows,
    parseWorkbook,
    parseFile,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = MTSParser;
  } else {
    root.MTS = root.MTS || {};
    root.MTS.Parser = MTSParser;
  }
})(typeof window !== 'undefined' ? window : globalThis);
