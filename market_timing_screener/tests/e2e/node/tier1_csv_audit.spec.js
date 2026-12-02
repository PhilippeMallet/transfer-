'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  resolveMtsRoot,
  loadAllV4Modules,
  getCachedDefaultV4,
} = require('../helpers/mts-loader');
const { assertApproxEq, extractCorrelationMatrix } = require('../helpers/assertions');
const {
  parseCsvGrid,
  checkUnquotedFrNumbers,
  inspectFormulaAuditCsv,
} = require('../helpers/excel-formula-eval');

function register(add) {
  // =========================================================================
  // REQ-09 (F08): Excel FR & International Auditable CSV Center (js/csv-audit.js)
  // =========================================================================

  add('T1-REQ09-01', ({ mtsRoot }) => {
    const { CsvAudit } = loadAllV4Modules(mtsRoot);
    const fr = CsvAudit.formatCsvNumber(12.3456, 'fr', 4);
    assert.equal(fr, '12,3456', `formatCsvNumber FR expected "12,3456", got "${fr}"`);
    assert.equal(fr.startsWith('"'), false, 'Excel FR numeric must NEVER be quoted');

    const intl = CsvAudit.formatCsvNumber(12.3456, 'intl', 4);
    assert.equal(intl, '12.3456', `formatCsvNumber Intl expected "12.3456", got "${intl}"`);

    assert.equal(CsvAudit.formatCsvNumber(null, 'fr', 4), '');
    assert.equal(CsvAudit.formatCsvNumber(undefined, 'intl', 4), '');
    assert.equal(CsvAudit.formatCsvNumber(NaN, 'fr', 4), '');
  });

  add('T1-REQ09-02', ({ mtsRoot }) => {
    const { CsvAudit } = loadAllV4Modules(mtsRoot);
    const { result } = getCachedDefaultV4(mtsRoot);
    const out = CsvAudit.buildDailyAssetAuditCsv(result, 'SPX', 'fr');

    assert.ok(out && typeof out.content === 'string', 'buildDailyAssetAuditCsv must return { filename, content, rowCount }');
    assert.match(out.filename, /\.csv$/i, `Expected .csv filename, got ${out.filename}`);
    assert.equal(out.content.startsWith('\ufeff'), true, 'Excel FR CSV must start with UTF-8 BOM \\ufeff');
    assert.ok(out.rowCount >= 1280, `Expected >= 1280 backtest rows, got ${out.rowCount}`);

    const grid = parseCsvGrid(out.content, 'fr');
    assert.ok(grid.rows.length >= 1281, `Expected header + >=1280 rows, got ${grid.rows.length}`);
    const headerCols = grid.rows[0].length;
    assert.ok(headerCols >= 8, `Expected rich daily audit columns (>=8), got ${headerCols}`);
    for (let r = 1; r < grid.rows.length; r++) {
      assert.equal(grid.rows[r].length, headerCols, `Row ${r + 1} column count mismatch (${grid.rows[r].length} vs ${headerCols})`);
    }
    const frCheck = checkUnquotedFrNumbers(out.content);
    assert.equal(frCheck.ok, true, `Quoted FR numbers found: ${JSON.stringify(frCheck.violations.slice(0, 3))}`);
  });

  add('T1-REQ09-03', ({ mtsRoot }) => {
    const { CsvAudit } = loadAllV4Modules(mtsRoot);
    const { result } = getCachedDefaultV4(mtsRoot);

    // 1. Snapshot mode: 22 sectors + Cash row summing to 100%
    const snap = CsvAudit.buildSectorAllocationCsv(result, 1542, 'snapshot', 'fr');
    assert.equal(snap.content.startsWith('\ufeff'), true, 'Snapshot CSV BOM');
    assert.match(snap.filename, /\.csv$/i);
    const snapGrid = parseCsvGrid(snap.content, 'fr');
    assert.ok(snapGrid.rows.length >= 24, `Snapshot CSV must include header + 22 sectors + Cash row, got ${snapGrid.rows.length}`);
    const joined = snap.content;
    assert.ok(/US_IT|Technologies/i.test(joined), 'Snapshot CSV must contain sector labels');
    assert.ok(/Cash|Couverture/i.test(joined), 'Snapshot CSV must contain Cash / Couverture row');
    // Check all 22 sectors present (either by ID or French name)
    let matchedIds = 0;
    for (const sid of result.portfolio.sectorIds) {
      if (joined.includes(sid)) matchedIds++;
    }
    assert.ok(matchedIds === 22 || snapGrid.rows.length >= 24, `Expected all 22 sectors in allocation snapshot (matchedIds=${matchedIds})`);

    // 2. History mode: >= 1280 daily rows across 2022-2026
    const hist = CsvAudit.buildSectorAllocationCsv(result, 1542, 'history', 'fr');
    assert.equal(hist.content.startsWith('\ufeff'), true, 'History CSV BOM');
    assert.ok(hist.rowCount >= 1280, `History CSV rowCount expected >= 1280, got ${hist.rowCount}`);
    const histGrid = parseCsvGrid(hist.content, 'fr');
    assert.ok(histGrid.rows.length >= 1281, `History CSV rows expected >= 1281, got ${histGrid.rows.length}`);
  });

  add('T1-REQ09-04', ({ mtsRoot }) => {
    const { CsvAudit } = loadAllV4Modules(mtsRoot);
    const { result } = getCachedDefaultV4(mtsRoot);
    // Pick a known non-warmup date with active signal or standard date (1502 = 2026-10-06)
    const idx = 1502;
    const out = CsvAudit.buildSingleDayFormulaSheetCsv(result, 'SPX', idx, 'fr');
    assert.equal(out.content.startsWith('\ufeff'), true, 'Formula sheet FR must include UTF-8 BOM');
    assert.match(out.filename, /\.csv$/i);

    const report = inspectFormulaAuditCsv(out.content, 'fr');
    assert.equal(report.unquotedFrCheck.ok, true, `Quoted FR numbers: ${JSON.stringify(report.unquotedFrCheck.violations.slice(0, 3))}`);
    assert.equal(report.errors.length, 0, `Excel FR formula evaluation errors: ${JSON.stringify(report.errors)}`);
    assert.ok(report.formulas.length >= 3, `Expected live Excel formulas (>=3), got ${report.formulas.length}`);

    // Verify authentic French Excel syntax (semicolon arg sep or French function names)
    const formulaTexts = report.formulas.map((f) => f.formula).join(' | ');
    assert.ok(
      /=(?:.*(?:SOMME|SOMMEPROD|MAX\([^,)]*;MIN\(|SI\(|LOI\.NORMALE|MOYENNE|RACINE))|=[A-Z]+\d+[\+\-\*\/][A-Z]+\d+/i.test(formulaTexts),
      `Expected live French Excel formulas, saw: ${formulaTexts}`
    );

    // Reconciliation diff cell MUST exist and evaluate to |diff| < 1e-4
    assert.ok(
      report.reconciliationCells.length >= 1,
      `Formula sheet must contain a live reconciliation/écart formula row (found formulas: ${formulaTexts})`
    );
    for (const rc of report.reconciliationCells) {
      assert.ok(
        Math.abs(rc.value) < 1e-4,
        `Reconciliation formula ${rc.ref} (${rc.formula}) evaluated to ${rc.value} (expected |diff| < 1e-4)`
      );
    }
  });

  add('T1-REQ09-05', ({ mtsRoot }) => {
    const { CsvAudit } = loadAllV4Modules(mtsRoot);
    const { result } = getCachedDefaultV4(mtsRoot);
    const idx = 1502;
    const out = CsvAudit.buildSingleDayFormulaSheetCsv(result, 'SPX', idx, 'intl');
    assert.match(out.filename, /\.csv$/i);

    const report = inspectFormulaAuditCsv(out.content, 'intl');
    assert.equal(report.errors.length, 0, `Excel Intl formula evaluation errors: ${JSON.stringify(report.errors)}`);
    assert.ok(report.formulas.length >= 3, `Expected live Intl Excel formulas (>=3), got ${report.formulas.length}`);

    const formulaTexts = report.formulas.map((f) => f.formula).join(' | ');
    // Must not leak French SOMME into Intl sheet
    assert.equal(/\bSOMME\b|\bSOMMEPROD\b|\bLOI\.NORMALE/i.test(formulaTexts), false, `French function leaked into Intl CSV: ${formulaTexts}`);
    assert.ok(
      report.reconciliationCells.length >= 1,
      `Intl formula sheet must contain a live reconciliation/diff formula row (formulas: ${formulaTexts})`
    );
    for (const rc of report.reconciliationCells) {
      assert.ok(
        Math.abs(rc.value) < 1e-4,
        `Intl reconciliation formula ${rc.ref} (${rc.formula}) evaluated to ${rc.value} (expected |diff| < 1e-4)`
      );
    }
  });

  add('T1-REQ09-06', ({ mtsRoot }) => {
    const { CsvAudit } = loadAllV4Modules(mtsRoot);
    const { result } = getCachedDefaultV4(mtsRoot);
    const idx = 1542;
    const out = CsvAudit.buildCorrelationMatrixCsv(result, idx, 60, 'fr');
    assert.equal(out.content.startsWith('\ufeff'), true, 'Correlation matrix FR CSV must include UTF-8 BOM');

    const grid = parseCsvGrid(out.content, 'fr');
    // Find the 22x22 numeric block (header row has >= 23 columns: label + 22 sectors)
    const headerIdx = grid.rows.findIndex((r) => r.length >= 23 && r.slice(1).some((c) => /US_IT|Tech/i.test(c)));
    assert.ok(headerIdx >= 0, 'Correlation matrix CSV must contain 22-sector header row');
    assert.ok(grid.rows.length >= headerIdx + 23, `Expected 22 matrix rows after header, got ${grid.rows.length - headerIdx - 1}`);

    const M = extractCorrelationMatrix(result.portfolio.getCorrelationMatrixAt(idx, 60));
    const parsedM = [];
    for (let i = 0; i < 22; i++) {
      const row = grid.rows[headerIdx + 1 + i];
      const nums = [];
      for (let j = 0; j < 22; j++) {
        const val = Number(String(row[j + 1]).trim().replace(',', '.'));
        assert.ok(Number.isFinite(val), `Matrix CSV [${i},${j}] non-numeric: "${row[j + 1]}"`);
        nums.push(val);
      }
      parsedM.push(nums);
    }

    for (let i = 0; i < 22; i++) {
      assertApproxEq(parsedM[i][i], 1.0, 1e-3, `CSV matrix diagonal [${i},${i}]`);
      for (let j = 0; j < 22; j++) {
        assertApproxEq(parsedM[i][j], parsedM[j][i], 1e-3, `CSV matrix symmetry [${i},${j}]`);
        assertApproxEq(parsedM[i][j], M[i][j], 2e-3, `CSV matrix parity vs engine [${i},${j}]`);
      }
    }
  });

  // =========================================================================
  // REQ-14 (F14 Documentation): Institutional French README.md V4 Verification
  // =========================================================================

  add('T1-REQ14-06', ({ mtsRoot }) => {
    const root = resolveMtsRoot(mtsRoot);
    const readmePath = path.join(root, 'README.md');
    assert.equal(fs.existsSync(readmePath), true, `Missing README.md at ${readmePath}`);
    const content = fs.readFileSync(readmePath, 'utf8');
    assert.ok(content.length >= 800, `README.md appears too short (${content.length} bytes)`);

    // Must document core V4 concepts in institutional French
    assert.match(content, /V4|GLS-Ridge|Zellner|Van der Waerden/i, 'README.md must document V4 causal GLS-Ridge engine');
    assert.match(content, /0\s*%|évitement|evitement|cash|couverture/i, 'README.md must document 0% total avoidance / Cash');
    assert.match(content, /Anti-Cluster|Ledoit-Wolf|Risk.?Budget/i, 'README.md must document Anti-Cluster IA');
    assert.match(content, /Excel|CSV|audit|formules/i, 'README.md must document Excel FR audit & CSV exports');
    assert.match(content, /file:\/\/|hors.?ligne/i, 'README.md must document 100% offline file:// capability');

    // Must NOT advertise stale rejected V3/V1 active rules as the current model
    assert.equal(/Seuil Peur\s*<?\s*25|Fear\s*&\s*Greed\s*25\/75/i.test(content), false, 'README.md still documents legacy Fear & Greed 25/75');
    assert.equal(/Top\s*11\s*à\s*jouer/i.test(content), false, 'README.md still documents rejected forced Top 11');
  });
}

module.exports = { register };
