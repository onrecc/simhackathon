// Cached datasheet facts for 3.3 V regulator candidates (source: each part's datasheet; not live).
const PART_FACTS = {
  "MCP1700T-3302E/TT": { manufacturer: "Microchip", topology: "LDO", vout: 3.3, dropout_v: 0.35, dropout_formula: "VR*1.03+VDO", vin_max: 6.0, iout_ma: 250, iq_ua: 1.6, datasheet: "https://ww1.microchip.com/downloads/en/DeviceDoc/MCP1700-Low-Quiescent-Current-LDO-20001826E.pdf" },
  "TPS7A2033PDBVR": { manufacturer: "Texas Instruments", topology: "LDO", vout: 3.3, dropout_v: 0.14, dropout_formula: "VOUT+VDO", vin_max: 6.0, iout_ma: 300, iq_ua: 6.5, datasheet: "https://www.ti.com/lit/ds/symlink/tps7a20.pdf" },
  "AP2112K-3.3TRG1": { manufacturer: "Diodes Incorporated", topology: "LDO", vout: 3.3, dropout_v: 0.4, dropout_formula: "VOUT+VDO", vin_max: 6.0, iout_ma: 600, iq_ua: 55, datasheet: "https://www.diodes.com/assets/Datasheets/AP2112.pdf" },
  "TPS63802DLAR": { manufacturer: "Texas Instruments", topology: "buck-boost", vout: 3.3, vin_min: 1.3, vin_max: 5.5, iout_ma: 2000, iq_ua: 11, datasheet: "https://www.ti.com/lit/ds/symlink/tps63802.pdf" },
  "TPS63020DSJR": { manufacturer: "Texas Instruments", topology: "buck-boost", vout: 3.3, vin_min: 1.8, vin_max: 5.5, iout_ma: 3000, iq_ua: 25, datasheet: "https://www.ti.com/lit/ds/symlink/tps63020.pdf" },
  "TPS63001DRCR": { manufacturer: "Texas Instruments", topology: "buck-boost", vout: 3.3, vin_min: 1.8, vin_max: 5.5, iout_ma: 1200, iq_ua: 50, datasheet: "https://www.ti.com/lit/ds/symlink/tps63001.pdf" },
};
// Cached DigiKey snapshot used only when the live lookup fails (from team runs today).
const DK_CACHE = {
  "TPS63020DSJR": { mpn: "TPS63020DSJR", manufacturer: "Texas Instruments", lifecycle: "active", lifecycleRaw: "Active", stock: 0, leadWeeks: 26, rohs: "ROHS3 Compliant", source: "cache" },
};

const ccr = $ref.codechecksretry ? $ref.codechecksretry.result : null; const cc1 = $ref.codechecks ? $ref.codechecks.result : null;
const cc = (ccr && ccr.chosen_mpn) ? ccr : cc1;
const all = [].concat((cc1 && cc1.attempts) || [], (ccr && ccr.attempts) || []);
const qtyBuild = Number($ref.start.build_qty) || 10;
const picks = ($ref.partsagent.picks || []).filter(p => p.role !== "regulator");
const lines = picks.map(p => ({ refdes: p.refdes, block_id: p.block_id, mpn: p.mpn, manufacturer: p.manufacturer, qty_per_board: Number(p.qty_per_board) || 1, role: p.role, reason: p.reason }));
if (cc && cc.chosen_mpn) lines.unshift({ refdes: "U_REG", block_id: "power", mpn: cc.chosen_mpn, manufacturer: (PART_FACTS[cc.chosen_mpn] || {}).manufacturer || "", qty_per_board: 1, role: "regulator", reason: "first candidate to pass code checks" });
const csv = ["refdes,qty_per_board,mpn,manufacturer"].concat(lines.map(l => [l.refdes, l.qty_per_board, l.mpn, '"' + l.manufacturer + '"'].join(","))).join("\n");
return { log_status: (cc && cc.chosen_mpn) ? "passed" : "failed", attempt_count: all.length, timestamp: new Date().toISOString(), lines, csv, build_qty: qtyBuild, regulator: cc && cc.chosen_mpn, regulator_attempts: all, regulator_ok: !!(cc && cc.chosen_mpn),
  detail: lines.length + " lines; regulator " + ((cc && cc.chosen_mpn) || "NONE PASSED") + " after " + all.length + " checked candidate(s)" };
