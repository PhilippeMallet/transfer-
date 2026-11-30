/* global window, module, XLSX */
(function (root) {
  'use strict';

  function parseDateCell(raw) {
    if (raw == null || raw === '') return null;
    if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
      return raw.toISOString().slice(0, 10);
    }
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 20000 && raw < 80000) {
      const utc = new Date(Math.round((raw - 25569) * 86400 * 1000));
      if (!Number.isNaN(utc.getTime())) return utc.toISOString().slice(0, 10);
    }
    const s = String(raw).trim();
    if (!s) return null;

    const iso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (iso) {
      return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
    }
    const eu = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (eu) {
      const a = Number(eu[1]);
      const b = Number(eu[2]);
      const y = eu[3];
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
    const cleaned = s.replace(/\s+/g, '').replace(/,/g, '.');
    const v = Number(cleaned);
    return Number.isFinite(v) ? v : null;
  }

  function isNaToken(raw) {
    return typeof raw === 'string' && raw.trim().startsWith('#');
  }

  /**
   * Extract raw column arrays from a SheetJS 2D row matrix.
   * Also preserves raw tokens per row so we can detect compacted BDH Dts=H columns
   * (from older Days=T exports where Bloomberg omitted #N/A holiday rows on Dts=H).
   */
  function extractSheetColumns(rows) {
    if (!rows || !rows.length) return { dates: [], rawCols: {}, rawRowTokens: {} };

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
      headerRowIdx = 0;
      dateColIdx = 0;
    }

    const headers = (rows[headerRowIdx] || []).map((h) => String(h || '').trim());
    const dateRows = []; // [{ date, row }]

    for (let r = headerRowIdx + 1; r < rows.length; r++) {
      const row = rows[r];
      if (!row || !row.length) continue;
      const d = parseDateCell(row[dateColIdx]);
      if (!d) continue;
      dateRows.push({ date: d, row });
    }

    // Sort by date ascending while keeping row order
    dateRows.sort((a, b) => a.date.localeCompare(b.date));
    const dates = dateRows.map((x) => x.date);
    const rawCols = {};
    const rawRowTokens = {};

    for (let c = 0; c < headers.length; c++) {
      if (c === dateColIdx || !headers[c]) continue;
      const h = headers[c];
      rawCols[h] = dateRows.map((x) => parseNumericCell(x.row[c]));
      rawRowTokens[h] = dateRows.map((x) => x.row[c]);
    }

    return { dates, rawCols, rawRowTokens };
  }

  // Backward-compatible helper used by unit tests
  function extractTableFromRows(rows) {
    const { dates, rawCols } = extractSheetColumns(rows);
    return { dates, cols: rawCols };
  }

  /**
   * Detect if a Bloomberg BDH Dts=H column was compacted at the top (Days=T behavior:
   * numeric values packed from row 0..K-1, followed strictly by nulls, with zero #N/A tokens).
   * If compacted, align it to the closest matching calendar axis!
   */
  function resolveColumnDateValues(dates, numArr, tokenArr, candidateAxes) {
    const n = dates.length;
    let lastNonNull = -1;
    let internalNulls = 0;
    let hasNaString = false;

    for (let i = 0; i < n; i++) {
      if (isNaToken(tokenArr[i])) hasNaString = true;
      if (numArr[i] != null) {
        lastNonNull = i;
      }
    }
    for (let i = 0; i <= lastNonNull; i++) {
      if (numArr[i] == null) internalNulls++;
    }

    const validCount = lastNonNull + 1;
    const trailingNulls = n - validCount;

    // A compacted Dts=H series has zero #N/A tokens, zero internal gaps, and >1 trailing empty rows
    const isCompacted = !hasNaString && internalNulls === 0 && validCount > 20 && trailingNulls >= 2;

    if (isCompacted && candidateAxes && candidateAxes.length) {
      // Find exact or closest calendar axis (within 2 days difference, e.g. latest EOD not yet published)
      for (const axis of candidateAxes) {
        if (axis.length === validCount) {
          return { srcDates: axis, srcValues: numArr.slice(0, validCount) };
        }
        if (axis.length === validCount + 1) {
          return { srcDates: axis.slice(0, validCount), srcValues: numArr.slice(0, validCount) };
        }
      }
    }

    return { srcDates: dates, srcValues: numArr };
  }

  function alignSeriesToMasterDates(masterDates, srcDates, srcValues) {
    const idxMap = new Map();
    for (let i = 0; i < srcDates.length; i++) {
      if (srcValues[i] != null) idxMap.set(srcDates[i], srcValues[i]);
    }
    if (idxMap.size === 0) return null;

    const out = new Array(masterDates.length).fill(null);
    let lastVal = null;
    for (let i = 0; i < masterDates.length; i++) {
      const d = masterDates[i];
      if (idxMap.has(d)) {
        lastVal = idxMap.get(d);
        out[i] = lastVal;
      } else if (lastVal != null) {
        out[i] = lastVal;
      }
    }
    return out;
  }

  function buildEurexAxis(euTradingDates) {
    // Eurex V2X skips May 1, Dec 24, and Dec 31 in addition to standard STOXX holidays
    return euTradingDates.filter((d) => {
      const md = d.slice(5);
      return md !== '05-01' && md !== '12-24' && md !== '12-31';
    });
  }

  function parseRawSheets(sheetsRowsMap, fileName, Config) {
    const sheetNames = Object.keys(sheetsRowsMap || {});
    const findSheet = (target) => sheetNames.find((s) => s.trim().toUpperCase() === target);

    const pricesSheetName = findSheet('PRICES') || sheetNames.find((s) => s.trim().toUpperCase() !== 'GUIDE_TICKERS') || sheetNames[0];
    const macroSheetName = findSheet('MACRO');
    const breadthSheetName = findSheet('BREADTH');

    const priceTbl = extractSheetColumns(pricesSheetName ? sheetsRowsMap[pricesSheetName] : []);
    const macroTbl = macroSheetName ? extractSheetColumns(sheetsRowsMap[macroSheetName]) : { dates: [], rawCols: {}, rawRowTokens: {} };
    const breadthTbl = breadthSheetName ? extractSheetColumns(sheetsRowsMap[breadthSheetName]) : { dates: [], rawCols: {}, rawRowTokens: {} };

    const masterDates = priceTbl.dates;
    if (!masterDates.length) {
      throw new Error('Aucune date valide trouvée dans le fichier. Vérifiez que la colonne "Date" est bien présente.');
    }

    // Extract reference US & EU trading date axes from flagship columns when #N/A holiday markers are present
    const spxColKey = Object.keys(priceTbl.rawCols).find((k) => Config.COLUMN_LOOKUP[Config.normalizeHeader(k)] === 'SPX');
    const sx5pColKey = Object.keys(priceTbl.rawCols).find((k) => Config.COLUMN_LOOKUP[Config.normalizeHeader(k)] === 'SX5P');

    const usAxis = spxColKey
      ? masterDates.filter((_, i) => priceTbl.rawCols[spxColKey][i] != null)
      : masterDates;
    const euAxis = sx5pColKey
      ? masterDates.filter((_, i) => priceTbl.rawCols[sx5pColKey][i] != null)
      : masterDates;
    const eurexAxis = buildEurexAxis(euAxis);

    const prices = {};
    const macro = {};
    const breadth = {};
    const matchedAssets = [];
    const emptyAssets = [];
    const unmatchedColumns = [];

    const macroKeys = new Set(Config.MACRO_SERIES.map((m) => m.key));
    const assetMap = new Map(Config.UNIVERSE.map((a) => [a.id, a]));

    // Process PRICES sheet
    for (const [rawCol, numArr] of Object.entries(priceTbl.rawCols)) {
      const tokenArr = priceTbl.rawRowTokens[rawCol] || [];
      const norm = Config.normalizeHeader(rawCol);

      const bMatch = norm.match(/^([A-Z0-9_]+)\s*(?:_|>|GT)\s*(?:MM)?(20|50)$/);
      if (bMatch) {
        const targetId = Config.COLUMN_LOOKUP[bMatch[1]];
        if (targetId && assetMap.has(targetId)) {
          const aligned = alignSeriesToMasterDates(masterDates, priceTbl.dates, numArr);
          if (aligned) {
            breadth[targetId] = breadth[targetId] || {};
            breadth[targetId]['gt' + bMatch[2]] = aligned;
          }
          continue;
        }
      }

      const mapped = Config.COLUMN_LOOKUP[norm];
      if (mapped && assetMap.has(mapped)) {
        const assetMeta = assetMap.get(mapped);
        const axes = assetMeta.region === 'US' ? [usAxis, masterDates] : [masterDates, euAxis];
        const { srcDates, srcValues } = resolveColumnDateValues(priceTbl.dates, numArr, tokenArr, axes);
        const aligned = alignSeriesToMasterDates(masterDates, srcDates, srcValues);
        if (aligned) {
          prices[mapped] = aligned;
          matchedAssets.push(mapped);
        } else {
          emptyAssets.push(rawCol);
        }
      } else if (mapped && macroKeys.has(mapped)) {
        const aligned = alignSeriesToMasterDates(masterDates, priceTbl.dates, numArr);
        if (aligned) macro[mapped] = aligned;
      } else {
        unmatchedColumns.push(rawCol);
      }
    }

    // Process MACRO sheet
    for (const [rawCol, numArr] of Object.entries(macroTbl.rawCols)) {
      const tokenArr = macroTbl.rawRowTokens[rawCol] || [];
      const norm = Config.normalizeHeader(rawCol);
      const mapped = Config.COLUMN_LOOKUP[norm];
      if (mapped && macroKeys.has(mapped)) {
        const validLen = numArr.filter((x) => x != null).length;
        const tailAxis = validLen > 0 && validLen <= masterDates.length
          ? masterDates.slice(masterDates.length - validLen)
          : masterDates;
        const axes = mapped === 'V2X'
          ? [eurexAxis, euAxis, macroTbl.dates]
          : [macroTbl.dates, tailAxis, usAxis];
        const { srcDates, srcValues } = resolveColumnDateValues(macroTbl.dates, numArr, tokenArr, axes);
        const aligned = alignSeriesToMasterDates(masterDates, srcDates, srcValues);
        if (aligned) macro[mapped] = aligned;
      }
    }

    // Process BREADTH sheet
    for (const [rawCol, numArr] of Object.entries(breadthTbl.rawCols)) {
      const norm = Config.normalizeHeader(rawCol);
      const m = norm.match(/^(.+?)(?:_|\s+)(?:GT|MM|PCT_GT_?)(20|50)$/);
      if (m) {
        const targetId = Config.COLUMN_LOOKUP[Config.normalizeHeader(m[1])];
        if (targetId && assetMap.has(targetId)) {
          const aligned = alignSeriesToMasterDates(masterDates, breadthTbl.dates, numArr);
          if (aligned) {
            breadth[targetId] = breadth[targetId] || {};
            breadth[targetId]['gt' + m[2]] = aligned;
          }
        }
      }
    }

    if (!matchedAssets.length) {
      throw new Error(
        'Aucune colonne d\'indice ou de secteur GICS valide trouvée. Vérifiez les tickers Bloomberg (ex: SPX Index, SX5P Index, S5INFT Index, MXEU0IT Index).'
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
        emptyAssets,
        macroCount: Object.keys(macro).length,
        breadthCount: Object.keys(breadth).length,
        unmatchedColumns,
      },
    };
  }

  function parseWorkbook(workbook, fileName, Config) {
    const sheetsRowsMap = {};
    for (const name of workbook.SheetNames || []) {
      sheetsRowsMap[name] = XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, raw: true, defval: null });
    }
    return parseRawSheets(sheetsRowsMap, fileName, Config);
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
    parseRawSheets,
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
