/* global window, module, XLSX, FileReader, TextDecoder */
(function (root) {
  'use strict';

  function formatValidDate(y, m, d) {
    if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
    if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return null;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (
      dt.getUTCFullYear() !== y ||
      dt.getUTCMonth() !== m - 1 ||
      dt.getUTCDate() !== d
    ) {
      return null;
    }
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  function excelSerialToIso(serial) {
    if (!Number.isFinite(serial) || serial <= 20000 || serial >= 80000) return null;
    const utc = new Date(Math.round((serial - 25569) * 86400 * 1000));
    if (Number.isNaN(utc.getTime())) return null;
    const y = utc.getUTCFullYear();
    if (y < 1900 || y > 2200) return null;
    return utc.toISOString().slice(0, 10);
  }

  function parseDateCell(raw) {
    if (raw == null || raw === '') return null;
    if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
      const y = raw.getUTCFullYear();
      if (y < 1900 || y > 2200) return null;
      return raw.toISOString().slice(0, 10);
    }
    if (typeof raw === 'number') {
      return excelSerialToIso(raw);
    }

    const s = String(raw).replace(/^\ufeff/, '').trim();
    if (!s || s.startsWith('#')) return null;

    // Stringified Excel serial number (e.g. "46000")
    if (/^\d{5}(?:\.\d+)?$/.test(s)) {
      const fromSerial = excelSerialToIso(Number(s));
      if (fromSerial) return fromSerial;
    }

    // ISO YYYY-MM-DD / YYYY/MM/DD / YYYY.MM.DD (with optional time suffix)
    const iso = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/);
    if (iso) {
      return formatValidDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    }

    // European DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY (or US MM/DD/YYYY when second field > 12)
    const eu = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:[T\s].*)?$/);
    if (eu) {
      const a = Number(eu[1]);
      const b = Number(eu[2]);
      const y = Number(eu[3]);
      const day = a > 12 ? a : (b > 12 ? b : a);
      const month = a > 12 ? b : (b > 12 ? a : b);
      return formatValidDate(y, month, day);
    }

    // Reject bare numeric strings (e.g. "2025" or "3756.07") so they never parse as dates
    if (/^[+-]?\d+(?:[.,]\d+)?$/.test(s)) {
      return null;
    }

    const parsed = new Date(s);
    if (!Number.isNaN(parsed.getTime())) {
      const y = parsed.getUTCFullYear();
      if (y >= 1900 && y <= 2200) {
        return parsed.toISOString().slice(0, 10);
      }
    }
    return null;
  }

  function parseNumericCell(raw) {
    if (raw == null || raw === '') return null;
    if (typeof raw === 'number') {
      return Number.isFinite(raw) ? raw : null;
    }
    const s = String(raw).replace(/^\ufeff/, '').trim();
    if (
      !s ||
      s.startsWith('#') ||
      /^n\/?a(?:\s+n\/?a)?$/i.test(s) ||
      s === '-' ||
      s === '--' ||
      s === '—' ||
      s === '–'
    ) {
      return null;
    }

    // Normalize Unicode minus and strip all whitespace (including NBSP & narrow NBSP thousands)
    let cleaned = s.replace(/\u2212/g, '-').replace(/[\s\u00A0\u202F]+/g, '');
    if (!cleaned) return null;

    const hasComma = cleaned.indexOf(',') !== -1;
    const hasDot = cleaned.indexOf('.') !== -1;

    if (hasComma && hasDot) {
      if (cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')) {
        // European thousands (dot) + decimal comma: "7.396,65"
        cleaned = cleaned.replace(/\./g, '').replace(',', '.');
      } else {
        // US thousands (comma) + decimal dot: "7,396.65"
        cleaned = cleaned.replace(/,/g, '');
      }
    } else if (hasComma) {
      const commaCount = (cleaned.match(/,/g) || []).length;
      if (commaCount > 1 && /^[+-]?\d{1,3}(?:,\d{3})+$/.test(cleaned)) {
        // Multi-group US integer thousands: "1,234,567"
        cleaned = cleaned.replace(/,/g, '');
      } else {
        // Single comma: always French decimal separator (preserves 3-decimal values like "23,369")
        cleaned = cleaned.replace(',', '.');
      }
    } else if (hasDot) {
      const dotCount = (cleaned.match(/\./g) || []).length;
      if (dotCount > 1 && /^[+-]?\d{1,3}(?:\.\d{3})+$/.test(cleaned)) {
        // Multi-group European integer thousands: "1.234.567"
        cleaned = cleaned.replace(/\./g, '');
      }
    }

    const v = Number(cleaned);
    return Number.isFinite(v) ? v : null;
  }

  function isNaToken(raw) {
    return typeof raw === 'string' && raw.replace(/^\ufeff/, '').trim().startsWith('#');
  }

  function isDateHeaderCell(cell) {
    const clean = String(cell || '').replace(/^\ufeff/, '').trim().toUpperCase();
    return (
      clean === 'DATE' ||
      clean === 'DATES' ||
      clean === 'TIME' ||
      clean === 'SEANCE' ||
      clean === 'SÉANCE' ||
      clean === 'DATE_ISO' ||
      clean === 'JOUR'
    );
  }

  function matchBreadthHeader(norm, Config) {
    const m = norm.match(
      /^(.+?)(?:[\s_]+(?:PCT[\s_]*(?:MEMB[\s_]*)?(?:PX[\s_]*)?)?(?:GT|MM)|[\s_]*(?:%[\s_]*)?>[\s_]*(?:MM)?)[\s_]*(20|50)(?:D(?:[\s_]*MOV[\s_]*AVG)?)?$/
    );
    if (!m) return null;
    const rawTarget = m[1].replace(/[_\s]+$/g, '');
    const targetId = Config.COLUMN_LOOKUP[Config.normalizeHeader(rawTarget)];
    if (!targetId) return null;
    return { targetId, field: 'gt' + m[2] };
  }

  /**
   * Extract raw column arrays from a 2D row matrix (SheetJS or native CSV).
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
        if (isDateHeaderCell(row[c])) {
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

    const headers = (rows[headerRowIdx] || []).map((h) => String(h || '').replace(/^\ufeff/, '').trim());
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

    // Process PRICES sheet (also accepts macro & breadth columns in single-sheet CSV files)
    for (const [rawCol, numArr] of Object.entries(priceTbl.rawCols)) {
      const tokenArr = priceTbl.rawRowTokens[rawCol] || [];
      const norm = Config.normalizeHeader(rawCol);

      const bMatch = matchBreadthHeader(norm, Config);
      if (bMatch && assetMap.has(bMatch.targetId)) {
        const aligned = alignSeriesToMasterDates(masterDates, priceTbl.dates, numArr);
        if (aligned) {
          breadth[bMatch.targetId] = breadth[bMatch.targetId] || {};
          breadth[bMatch.targetId][bMatch.field] = aligned;
        }
        continue;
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
      const bMatch = matchBreadthHeader(norm, Config);
      if (bMatch && assetMap.has(bMatch.targetId)) {
        const aligned = alignSeriesToMasterDates(masterDates, breadthTbl.dates, numArr);
        if (aligned) {
          breadth[bMatch.targetId] = breadth[bMatch.targetId] || {};
          breadth[bMatch.targetId][bMatch.field] = aligned;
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

  function countDelimiterOutsideQuotes(line, delimiter) {
    let count = 0;
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQuotes) {
        if (ch === '"') {
          if (line[i + 1] === '"') i++;
          else inQuotes = false;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === delimiter) {
        count++;
      }
    }
    return count;
  }

  function detectCsvDelimiter(cleanText) {
    const rawLines = cleanText.split(/\r\n|\n|\r/);
    const lines = [];
    for (let i = 0; i < rawLines.length && lines.length < 15; i++) {
      if (rawLines[i].trim().length > 0) lines.push(rawLines[i]);
    }
    if (!lines.length) return ',';

    let headerIdx = 0;
    const dateHeaderRe = /(?:^|[;,\t"\s])(DATE|DATES|TIME|SEANCE|SÉANCE|DATE_ISO|JOUR)(?:$|[;,\t"\s])/i;
    for (let i = 0; i < lines.length; i++) {
      if (dateHeaderRe.test(lines[i])) {
        headerIdx = i;
        break;
      }
    }

    const headerLine = lines[headerIdx];
    const dataLines = lines.slice(headerIdx + 1);
    const candidates = [';', ',', '\t'];
    let bestDelim = ',';
    let bestScore = -1;

    for (const d of candidates) {
      const hCount = countDelimiterOutsideQuotes(headerLine, d);
      if (hCount <= 0) continue;

      let exactMatches = 0;
      for (const dl of dataLines) {
        if (countDelimiterOutsideQuotes(dl, d) === hCount) exactMatches++;
      }
      const consistency = dataLines.length > 0 ? exactMatches / dataLines.length : 1;
      const score = consistency * 1000 + Math.min(hCount, 100) + (d === ';' ? 0.1 : 0);
      if (score > bestScore) {
        bestScore = score;
        bestDelim = d;
      }
    }

    return bestDelim;
  }

  function parseCsvRows(cleanText, delimiter) {
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;

    for (let i = 0; i < cleanText.length; i++) {
      const ch = cleanText[i];
      if (inQuotes) {
        if (ch === '"') {
          if (cleanText[i + 1] === '"') {
            field += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          field += ch;
        }
      } else if (ch === '"' && field.trim().length === 0) {
        field = '';
        inQuotes = true;
      } else if (ch === delimiter) {
        row.push(field);
        field = '';
      } else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && cleanText[i + 1] === '\n') i++;
        row.push(field);
        field = '';
        if (row.some((c) => c.trim() !== '')) {
          rows.push(row);
        }
        row = [];
      } else {
        field += ch;
      }
    }

    if (field.length > 0 || row.length > 0) {
      row.push(field);
      if (row.some((c) => c.trim() !== '')) {
        rows.push(row);
      }
    }

    return rows;
  }

  /**
   * Native 100% offline RFC-4180 CSV parser supporting French (';' + decimal ',')
   * and International (',' + quoted thousands) exports, UTF-8 BOM, Excel sep=,
   * #N/A cleanup, and single-sheet prices + macro + breadth columns.
   */
  function parseCsvText(text, filename, Config) {
    let fileName = filename;
    let cfg = Config;
    if (typeof filename === 'object' && filename && filename.UNIVERSE && !Config) {
      cfg = filename;
      fileName = 'Fichier CSV importé';
    }

    if (typeof text !== 'string' || text.replace(/^\ufeff/, '').trim() === '') {
      throw new Error('Le fichier CSV est vide.');
    }

    let cleanText = text.replace(/^\ufeff/, '');
    let delimiter = null;

    // Optional Excel sep= directive on first line (e.g. "sep=;")
    const sepMatch = cleanText.match(/^[ \t]*sep=([;,\t])[ \t]*(?:\r\n|\n|\r|$)/i);
    if (sepMatch) {
      delimiter = sepMatch[1];
      cleanText = cleanText.slice(sepMatch[0].length);
    }

    if (cleanText.trim() === '') {
      throw new Error('Le fichier CSV est vide.');
    }

    if (!delimiter) {
      delimiter = detectCsvDelimiter(cleanText);
    }

    const rows = parseCsvRows(cleanText, delimiter);
    if (!rows.length) {
      throw new Error('Le fichier CSV est vide.');
    }

    return parseRawSheets({ PRICES: rows }, fileName || 'Fichier CSV importé', cfg);
  }

  function parseWorkbook(workbook, fileName, Config) {
    const sheetsRowsMap = {};
    for (const name of workbook.SheetNames || []) {
      sheetsRowsMap[name] = XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, raw: true, defval: null });
    }
    return parseRawSheets(sheetsRowsMap, fileName, Config);
  }

  async function readFileAsText(file) {
    if (file && typeof file.text === 'function') {
      return file.text();
    }
    if (typeof FileReader !== 'undefined') {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Impossible de lire le fichier CSV.'));
        reader.readAsText(file, 'UTF-8');
      });
    }
    if (file && typeof file.arrayBuffer === 'function') {
      const buf = await file.arrayBuffer();
      return new TextDecoder('utf-8').decode(buf);
    }
    throw new Error('Impossible de lire le contenu du fichier CSV.');
  }

  async function parseFile(file, Config) {
    const fileName = file && file.name ? String(file.name) : '';
    const fileType = file && file.type ? String(file.type).toLowerCase() : '';
    const isCsv =
      /\.(csv|tsv)$/i.test(fileName) ||
      fileType === 'text/csv' ||
      fileType === 'application/csv' ||
      fileType === 'text/tab-separated-values';

    if (isCsv) {
      const text = await readFileAsText(file);
      return parseCsvText(text, fileName || 'Fichier CSV importé', Config);
    }

    if (typeof XLSX === 'undefined') {
      throw new Error(
        'La lecture des classeurs Excel (.xlsx/.xls) nécessite la librairie SheetJS (indisponible en mode hors-ligne). ' +
        'Exportez votre feuille Bloomberg au format .csv (séparateur « ; » ou « , ») pour un import 100 % hors-ligne.'
      );
    }
    const buf = await file.arrayBuffer();
    const workbook = XLSX.read(buf, { type: 'array', cellDates: true });
    return parseWorkbook(workbook, fileName, Config);
  }

  const MTSParser = {
    parseDateCell,
    parseNumericCell,
    extractTableFromRows,
    parseRawSheets,
    parseCsvText,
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
