import { Ctx } from './audit.js';
import { createUser, setSetting, userCount } from './auth.js';
import { createDashboard, pinView } from './dashboards.js';
import { DB, bad, run, tx } from './db.js';
import { receiveOrder, recordEvent, requestOrder, reviewEntry, saveTemplate, setOrderStatus } from './extras.js';
import { addSchedule, createEquipment, logEquipmentEvent } from './equipment.js';
import { addAction, closeDeviation, raiseDeviation, requestChange, resolveAction } from './quality.js';
import { recordTraining } from './training.js';
import { addProtocolVersion, approveProtocolVersion, createEntry, createProtocol, lockEntry } from './notebook.js';
import { ResultRowInput, createResultSet } from './results.js';
import { aliquot, createLocation, createSample, createType, updateSample } from './samples.js';

export const DEMO_USER = 'demo';
export const DEMO_PASSWORD = 'samplestead-demo';

/** Deterministic noise, so the demo lab and the accuracy tests see the same numbers on every machine. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const day = (offset: number, base = new Date()): string => new Date(base.getTime() + offset * 86400_000).toISOString().slice(0, 10);

export const DEMO_IC50 = { Staurosporine: 0.012, Doxorubicin: 0.35, 'SW-117': 4.2 } as const;

/** The standard sample types offered on first run. */
export function seedStarterTypes(ctx: Ctx): void {
  const s = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required });
  createType(ctx, { name: 'Cell line', prefix: 'CL', description: 'Cultured cells, as master stocks and frozen vials.', schema: s({
    species: { type: 'string', title: 'Species', enum: ['human', 'mouse', 'rat', 'hamster', 'other'] },
    tissue: { type: 'string', title: 'Tissue of origin' },
    passage: { type: 'integer', title: 'Passage' },
    medium: { type: 'string', title: 'Culture medium' },
    frozen_on: { type: 'string', title: 'Frozen on', format: 'date' },
    mycoplasma_tested: { type: 'string', title: 'Mycoplasma tested on', format: 'date' },
  }, ['species']) });
  createType(ctx, { name: 'Plasmid', prefix: 'PL', description: 'Plasmid DNA preparations.', schema: s({
    backbone: { type: 'string', title: 'Backbone' },
    insert: { type: 'string', title: 'Insert' },
    resistance: { type: 'string', title: 'Bacterial resistance', enum: ['ampicillin', 'kanamycin', 'chloramphenicol', 'spectinomycin'] },
    concentration: { type: 'number', title: 'Concentration', unit: 'ng/µL' },
    sequence_verified: { type: 'boolean', title: 'Sequence verified' },
  }) });
  createType(ctx, { name: 'Antibody', prefix: 'AB', description: 'Primary and secondary antibodies.', schema: s({
    target: { type: 'string', title: 'Target' },
    host: { type: 'string', title: 'Host species', enum: ['rabbit', 'mouse', 'goat', 'rat', 'donkey'] },
    clonality: { type: 'string', title: 'Clonality', enum: ['monoclonal', 'polyclonal'] },
    conjugate: { type: 'string', title: 'Conjugate' },
    dilution: { type: 'string', title: 'Working dilution' },
  }, ['target']) });
  createType(ctx, { name: 'Tissue', prefix: 'TS', description: 'Tissue specimens and material derived from them.', schema: s({
    organism: { type: 'string', title: 'Organism' },
    organ: { type: 'string', title: 'Organ' },
    donor: { type: 'string', title: 'Donor or animal ID' },
    collected_on: { type: 'string', title: 'Collected on', format: 'date' },
    preservation: { type: 'string', title: 'Preservation', enum: ['fresh frozen', 'FFPE', 'RNAlater', 'fixed'] },
  }) });
  createType(ctx, { name: 'Compound', prefix: 'CP', description: 'Small molecules and their stock solutions.', schema: s({
    target: { type: 'string', title: 'Known target' },
    molecular_weight: { type: 'number', title: 'Molecular weight', unit: 'g/mol' },
    stock_concentration: { type: 'number', title: 'Stock concentration', unit: 'mM' },
    solvent: { type: 'string', title: 'Solvent', enum: ['DMSO', 'water', 'ethanol', 'PBS'] },
  }) });
  createType(ctx, { name: 'Reagent', prefix: 'RG', is_inventory: true, description: 'Reagents, kits and consumables tracked by quantity, lot and expiry.', schema: s({
    supplier: { type: 'string', title: 'Supplier' },
    catalog_number: { type: 'string', title: 'Catalog number' },
    storage_temperature: { type: 'string', title: 'Storage', enum: ['room temperature', '4 °C', '-20 °C', '-80 °C'] },
  }) });
}

/** Fill an empty database with a small, realistic lab. Refuses to run on a database that already has records. */
export function seedDemo(db: DB, dataDir: string): { username: string; password: string } {
  if (userCount(db) > 0) throw bad('The demo lab can only be loaded into an empty database');
  const sys: Ctx = { db, actor: { id: null, name: 'system' }, via: 'system', dataDir };
  const rand = mulberry32(20261129);
  const noise = (sd: number) => (rand() + rand() + rand() + rand() - 2) * sd * 1.73;

  return tx(db, () => {
    const demo = createUser(sys, { username: DEMO_USER, display_name: 'Dana Demo', password: DEMO_PASSWORD, role: 'admin' });
    const maria = createUser(sys, { username: 'maria', display_name: 'Maria Okafor', password: `${DEMO_PASSWORD}-2`, role: 'member' });
    const jun = createUser(sys, { username: 'jun', display_name: 'Jun Tanaka', password: `${DEMO_PASSWORD}-3`, role: 'member' });
    const as = (u: { id: number; display_name: string }): Ctx => ({ db, actor: { id: u.id, name: u.display_name, role: 'member' }, via: 'user', dataDir });
    const D = as(demo), M = as(maria), J = as(jun);
    // locking and reviewing are signatures, and a signature needs the signer's password
    const pw = new Map<Ctx, string>([[D, DEMO_PASSWORD], [M, `${DEMO_PASSWORD}-2`], [J, `${DEMO_PASSWORD}-3`]]);
    seedStarterTypes(D);
    const typeId = (name: string) => (db.prepare('SELECT id FROM sample_type WHERE name = ?').get(name) as { id: number }).id;
    const CL = typeId('Cell line'), PL = typeId('Plasmid'), AB = typeId('Antibody'), TS = typeId('Tissue'), CP = typeId('Compound'), RG = typeId('Reagent');

    /* storage */
    const room = createLocation(D, { name: 'Lab 2.14', kind: 'room' });
    const freezer = createLocation(D, { name: 'Freezer A (-80 °C)', kind: 'freezer', parent_id: room.id });
    const rack1 = createLocation(D, { name: 'Rack 1', kind: 'rack', parent_id: freezer.id });
    const box1 = createLocation(D, { name: 'Box 1 - HEK293', kind: 'box', parent_id: rack1.id, grid_rows: 9, grid_cols: 9 });
    const box2 = createLocation(D, { name: 'Box 2 - Cell lines', kind: 'box', parent_id: rack1.id, grid_rows: 9, grid_cols: 9 });
    const rack2 = createLocation(D, { name: 'Rack 2', kind: 'rack', parent_id: freezer.id });
    const box3 = createLocation(D, { name: 'Box 3 - Tissue', kind: 'box', parent_id: rack2.id, grid_rows: 9, grid_cols: 9 });
    const minus20 = createLocation(D, { name: 'Freezer B (-20 °C)', kind: 'freezer', parent_id: room.id });
    const plBox = createLocation(D, { name: 'Plasmid box', kind: 'box', parent_id: minus20.id, grid_rows: 8, grid_cols: 12 });
    const cpBox = createLocation(D, { name: 'Compound stocks', kind: 'box', parent_id: minus20.id, grid_rows: 5, grid_cols: 5 });
    const fridge = createLocation(D, { name: 'Fridge 1 (4 °C)', kind: 'fridge', parent_id: room.id });
    const abShelf = createLocation(D, { name: 'Antibody shelf', kind: 'shelf', parent_id: fridge.id });
    const reagentShelf = createLocation(D, { name: 'Reagent shelf', kind: 'shelf', parent_id: fridge.id });
    const cabinet = createLocation(D, { name: 'Chemical cabinet', kind: 'cabinet', parent_id: room.id });

    const backdate = (table: string, id: number, offset: number) => {
      const at = new Date(Date.now() + offset * 86400_000).toISOString();
      run(db, `UPDATE ${table} SET created_at = ?, updated_at = ? WHERE id = ?`, at, at, id);
    };

    /* cell lines: a master stock, then passages frozen down over several weeks */
    const hek = createSample(M, { type_id: CL, name: 'HEK293', fields: { species: 'human', tissue: 'embryonic kidney', passage: 12, medium: 'DMEM + 10% FBS', frozen_on: day(-70), mycoplasma_tested: day(-72) }, location_id: box1.id, position: 'A1', quantity: 1, unit: 'vial', notes: 'Master stock from the cell bank. Do not use for routine work.' });
    backdate('sample', hek.id, -70);
    const hekVials: { id: number; code: string; passage: number }[] = [];
    [[13, -56, 6], [15, -35, 5], [17, -14, 6]].forEach(([passage, offset, n]) => {
      const kids = aliquot(M, hek.id, { count: n, quantity_each: 1, unit: 'vial', location_id: box1.id });
      for (const k of kids) {
        updateSample(M, k.id, { fields: { passage, frozen_on: day(offset) } });
        backdate('sample', k.id, offset);
        hekVials.push({ id: k.id, code: k.code, passage });
      }
    });
    // two vials already used
    updateSample(J, hekVials[0].id, { status: 'depleted', quantity: 0 });
    updateSample(J, hekVials[6].id, { status: 'in_use' });

    const hela = createSample(J, { type_id: CL, name: 'HeLa', fields: { species: 'human', tissue: 'cervix', passage: 8, medium: 'DMEM + 10% FBS', frozen_on: day(-90), mycoplasma_tested: day(-91) }, location_id: box2.id, position: 'A1', quantity: 1, unit: 'vial' });
    backdate('sample', hela.id, -90);
    for (const k of aliquot(J, hela.id, { count: 4, quantity_each: 1, unit: 'vial', location_id: box2.id })) { updateSample(J, k.id, { fields: { passage: 9, frozen_on: day(-60) } }); backdate('sample', k.id, -60); }
    const a549 = createSample(J, { type_id: CL, name: 'A549', fields: { species: 'human', tissue: 'lung', passage: 21, medium: 'F-12K + 10% FBS', frozen_on: day(-40) }, location_id: box2.id, position: 'C1', quantity: 1, unit: 'vial', notes: 'Mycoplasma test still pending.' });
    backdate('sample', a549.id, -40);
    for (const k of aliquot(J, a549.id, { count: 3, quantity_each: 1, unit: 'vial', location_id: box2.id })) { updateSample(J, k.id, { fields: { passage: 22, frozen_on: day(-20) } }); backdate('sample', k.id, -20); }
    const cho = createSample(M, { type_id: CL, name: 'CHO-K1', fields: { species: 'hamster', tissue: 'ovary', passage: 30, medium: 'Ham F-12 + 10% FBS', frozen_on: day(-120), mycoplasma_tested: day(-121) }, location_id: box2.id, position: 'E1', quantity: 2, unit: 'vial' });
    backdate('sample', cho.id, -120);

    /* plasmids */
    const plasmids: [string, string, string, string, number, boolean, number][] = [
      ['pcDNA3.1-GFP', 'pcDNA3.1', 'EGFP', 'ampicillin', 812, true, -150], ['pLKO.1-shCtrl', 'pLKO.1', 'scrambled shRNA', 'ampicillin', 640, true, -130],
      ['pLKO.1-shTP53', 'pLKO.1', 'TP53 shRNA', 'ampicillin', 598, true, -128], ['pX459-sgAAVS1', 'pX459', 'AAVS1 sgRNA', 'ampicillin', 455, true, -95],
      ['pET28a-His-TEV', 'pET28a', 'TEV protease', 'kanamycin', 1020, true, -200], ['pMD2.G', 'pMD2.G', 'VSV-G envelope', 'ampicillin', 730, false, -110],
      ['psPAX2', 'psPAX2', 'gag/pol', 'ampicillin', 690, false, -110], ['pUC19', 'pUC19', 'none', 'ampicillin', 1500, true, -300],
    ];
    plasmids.forEach(([name, backbone, insert, resistance, concentration, verified, offset], i) => {
      const p = createSample(i % 2 ? J : M, { type_id: PL, name, fields: { backbone, insert, resistance, concentration, sequence_verified: verified }, location_id: plBox.id, position: `A${i + 1}`, quantity: 50, unit: 'µL' });
      backdate('sample', p.id, offset);
    });

    /* antibodies */
    const antibodies: [string, string, string, string, string, string, number][] = [
      ['anti-GAPDH', 'GAPDH', 'mouse', 'monoclonal', 'none', '1:5000', 0.2], ['anti-p53 (DO-1)', 'p53', 'mouse', 'monoclonal', 'none', '1:1000', 0.1],
      ['anti-beta-actin', 'beta-actin', 'rabbit', 'polyclonal', 'none', '1:2000', 0.15], ['anti-Ki67', 'Ki67', 'rabbit', 'monoclonal', 'none', '1:500', 0.05],
      ['anti-mouse IgG HRP', 'mouse IgG', 'goat', 'polyclonal', 'HRP', '1:10000', 0.4], ['anti-rabbit IgG AF488', 'rabbit IgG', 'donkey', 'polyclonal', 'Alexa Fluor 488', '1:1000', 0.5],
    ];
    antibodies.forEach(([name, target, host, clonality, conjugate, dilution, qty], i) => {
      const a = createSample(i % 2 ? M : J, { type_id: AB, name, fields: { target, host, clonality, conjugate, dilution }, location_id: abShelf.id, quantity: qty, unit: 'mL', lot: `AB${2400 + i * 7}`, expires_on: day(120 + i * 45) });
      backdate('sample', a.id, -180 + i * 20);
    });

    /* tissue with derived material */
    const liver = createSample(J, { type_id: TS, name: 'Mouse liver, animal M-042', fields: { organism: 'Mus musculus', organ: 'liver', donor: 'M-042', collected_on: day(-45), preservation: 'fresh frozen' }, location_id: box3.id, position: 'A1', quantity: 1, unit: 'piece' });
    backdate('sample', liver.id, -45);
    aliquot(J, liver.id, { count: 3, quantity_each: 30, unit: 'mg', location_id: box3.id, name: 'Mouse liver M-042, 30 mg piece' }).forEach((k) => backdate('sample', k.id, -44));
    const kidney = createSample(J, { type_id: TS, name: 'Mouse kidney, animal M-042', fields: { organism: 'Mus musculus', organ: 'kidney', donor: 'M-042', collected_on: day(-45), preservation: 'RNAlater' }, location_id: box3.id, position: 'B1', quantity: 2, unit: 'piece' });
    backdate('sample', kidney.id, -45);

    /* compounds */
    const compounds: [string, string, number, number][] = [['Staurosporine', 'pan-kinase', 466.5, 1], ['Doxorubicin', 'topoisomerase II', 543.5, 10], ['SW-117', 'unknown', 389.4, 10]];
    const cpIds: Record<string, number> = {};
    compounds.forEach(([name, target, mw, stock], i) => {
      const c = createSample(M, { type_id: CP, name, fields: { target, molecular_weight: mw, stock_concentration: stock, solvent: 'DMSO' }, location_id: cpBox.id, position: `A${i + 1}`, quantity: 200, unit: 'µL' });
      cpIds[name] = c.id;
      backdate('sample', c.id, -100);
    });

    /* reagents: some expired, some expiring soon, some low on stock */
    const reagents: [string, string, string, string, number, string, number, number | null, number, number][] = [
      ['DMEM, high glucose', 'Gibco', '11965092', '4 °C', 6, 'bottle', 21, 2, reagentShelf.id, -60],
      ['Fetal bovine serum', 'Sigma', 'F7524', '-20 °C', 1, 'bottle', 200, 2, minus20.id, -90],
      ['Trypsin-EDTA 0.25%', 'Gibco', '25200056', '-20 °C', 4, 'bottle', 9, 2, minus20.id, -50],
      ['Penicillin-Streptomycin', 'Gibco', '15140122', '-20 °C', 3, 'bottle', 160, 1, minus20.id, -80],
      ['PBS, pH 7.4', 'Gibco', '10010023', 'room temperature', 12, 'bottle', 400, 4, cabinet.id, -30],
      ['CellTiter-Glo', 'Promega', 'G7570', '-20 °C', 1, 'kit', -12, 1, minus20.id, -200],
      ['DMSO, cell culture grade', 'Sigma', 'D2650', 'room temperature', 2, 'bottle', 500, 1, cabinet.id, -140],
      ['Lipofectamine 3000', 'Invitrogen', 'L3000015', '4 °C', 0.3, 'mL', 16, 0.5, reagentShelf.id, -75],
      ['Opti-MEM', 'Gibco', '31985070', '4 °C', 2, 'bottle', -3, 1, reagentShelf.id, -110],
      ['BCA protein assay kit', 'Thermo', '23225', 'room temperature', 1, 'kit', 280, 1, cabinet.id, -160],
      ['Puromycin 10 mg/mL', 'Gibco', 'A1113803', '-20 °C', 5, 'vial', 330, 2, minus20.id, -65],
      ['Ethanol 70%', 'VWR', '20821.330', 'room temperature', 3, 'L', 700, 5, cabinet.id, -25],
    ];
    reagents.forEach(([name, supplier, cat, storage, qty, unit, expiresIn, low, loc, offset], i) => {
      const r = createSample(i % 3 ? M : D, { type_id: RG, name, fields: { supplier, catalog_number: cat, storage_temperature: storage }, location_id: loc, quantity: qty, unit, lot: `L${310 + i * 13}`, expires_on: day(expiresIn), low_stock_at: low });
      backdate('sample', r.id, offset);
    });

    /* protocols */
    const thaw = createProtocol(M, { name: 'Thawing cryopreserved cells', body_md: '1. Warm complete medium in a 37 °C water bath.\n2. Thaw the vial in the water bath until a small ice crystal remains.\n3. Transfer the cells to 9 mL of warm medium.\n4. Spin at 200 g for 5 minutes and discard the supernatant.\n5. Resuspend in 10 mL of medium and seed a T75 flask.\n6. Change the medium the next day.' });
    addProtocolVersion(M, thaw.id, { body_md: '1. Warm complete medium in a 37 °C water bath.\n2. Thaw the vial in the water bath for at most 2 minutes, until a small ice crystal remains.\n3. Transfer the cells dropwise to 9 mL of warm medium.\n4. Spin at 200 g for 5 minutes and discard the supernatant.\n5. Resuspend in 10 mL of medium and seed a T75 flask.\n6. Count cells and record viability with trypan blue.\n7. Change the medium the next day.', change_note: 'Added a time limit for thawing and a viability count.' });
    const thawV2 = (db.prepare('SELECT id FROM protocol_version WHERE protocol_id = ? AND version = 2').get(thaw.id) as { id: number }).id;
    const thawV1 = (db.prepare('SELECT id FROM protocol_version WHERE protocol_id = ? AND version = 1').get(thaw.id) as { id: number }).id;
    const ctg = createProtocol(J, { name: 'CellTiter-Glo viability assay', body_md: '1. Seed 5,000 cells per well in 90 µL in a white 96-well plate. Leave column 1 and 12 as controls.\n2. After 24 hours add 10 µL of compound at 10x final concentration, in triplicate.\n3. Incubate for 72 hours.\n4. Equilibrate the plate and the reagent to room temperature for 30 minutes.\n5. Add 100 µL of CellTiter-Glo reagent per well and shake for 2 minutes.\n6. Wait 10 minutes, then read luminescence.' });
    const ctgV = (db.prepare('SELECT id FROM protocol_version WHERE protocol_id = ? AND version = 1').get(ctg.id) as { id: number }).id;
    // the lab head approves the protocols in use; the passaging protocol below is left waiting for approval
    const head: Ctx = { ...D, actor: { ...D.actor, role: 'admin' } };
    for (const v of [thawV1, thawV2, ctgV]) approveProtocolVersion(head, v, { password: pw.get(D) });
    createProtocol(M, { name: 'Passaging adherent cells', body_md: '1. Aspirate the medium and wash once with PBS.\n2. Add 2 mL of trypsin-EDTA and incubate at 37 °C for 3 to 5 minutes.\n3. Stop with 8 mL of complete medium.\n4. Split 1:5 to 1:10 into new flasks.\n5. Record the new passage number.' });

    /* notebook entries */
    const entries: [Ctx, string, number, string, number | null, number[], boolean][] = [
      [M, 'Thawed HEK293 P13 for expansion', -55, `Thawed one vial of ${hekVials[0].code} following the thawing protocol. Viability after thaw was 91% by trypan blue. Seeded one T75.`, thawV1, [hekVials[0].id, hek.id], true],
      [M, 'Froze down HEK293 P15', -35, 'Expanded to four T175 flasks, harvested at about 80% confluence and froze 5 vials at 2 million cells per vial. Viability before freezing was 96%.', null, hekVials.slice(6, 11).map((v) => v.id), true],
      [J, 'Mycoplasma test, all active lines', -30, 'PCR-based mycoplasma test on supernatants from HEK293, HeLa and CHO-K1. All negative. A549 was not in culture and still needs testing.', null, [hek.id, hela.id, cho.id], true],
      [J, 'Liver M-042 sectioning', -44, 'Cut the fresh frozen liver from animal M-042 into three 30 mg pieces for RNA and protein extraction. Kept on dry ice throughout.', null, [liver.id], true],
      [M, 'Thawed HEK293 P15 for the viability screen', -16, `Thawed ${hekVials[6].code} with version 2 of the thawing protocol. Viability after thaw was 94%. Cells attached well by the next morning.`, thawV2, [hekVials[6].id], true],
      [M, 'Froze down HEK293 P17', -14, 'Froze 6 vials at passage 17. Viability before freezing was 97%. Stored in Box 1.', null, hekVials.slice(11).map((v) => v.id), true],
      [J, 'Dose-response screen, three compounds on HEK293', -9, `Ran the CellTiter-Glo assay on HEK293 from ${hekVials[6].code} with staurosporine, doxorubicin and SW-117. Eight doses in triplicate, 72 hours of treatment. Plate read on the luminometer, raw file attached to the result set.`, ctgV, [hekVials[6].id, ...Object.values(cpIds)], true],
      [D, 'Stock check, week 47', -4, 'CellTiter-Glo kit is past its expiry date and Opti-MEM expired this week. Lipofectamine is nearly empty. Ordered replacements for all three.', null, [], false],
    ];
    const entryIds: number[] = [];
    for (const [who, title, offset, body, pv, sampleIds, lock] of entries) {
      const e = createEntry(who, { title, entry_date: day(offset), body_md: body, protocol_version_id: pv, sample_ids: sampleIds });
      backdate('entry', e.id, offset);
      if (lock) lockEntry(who, e.id, { password: pw.get(who) });
      entryIds.push(e.id);
    }

    /* results: viability log by passage */
    const viability: ResultRowInput[] = [];
    const base: Record<number, number> = { 13: 91, 15: 94.5, 17: 96.5 };
    for (const v of hekVials) viability.push({ sample_id: v.id, analyte: 'viability', value: Math.round((base[v.passage] + noise(1.2)) * 10) / 10, unit: '%' });
    createResultSet(M, { name: 'HEK293 post-thaw viability log', assay: 'trypan blue viability', run_date: day(-10), notes: 'One count per frozen vial lot, measured at thaw or at freeze.' }, viability);

    /* results: a 96-well dose-response plate with known midpoints */
    const doses = [0.001, 0.003, 0.01, 0.03, 0.1, 0.3, 1, 3];
    const scale: Record<string, number> = { Staurosporine: 1, Doxorubicin: 10, 'SW-117': 30 };
    const hill: Record<string, number> = { Staurosporine: 1.3, Doxorubicin: 1.0, 'SW-117': 1.6 };
    const plate: ResultRowInput[] = [];
    const rowsOf: Record<string, string[]> = { Staurosporine: ['A', 'B', 'C'], Doxorubicin: ['D', 'E', 'F'], 'SW-117': ['G', 'H'] };
    const top = 100000, bottom = 4000;
    for (const [compound, rows] of Object.entries(rowsOf)) {
      rows.forEach((row, rep) => {
        doses.forEach((d, i) => {
          const dose = Number((d * scale[compound]).toPrecision(3));
          const ic50 = DEMO_IC50[compound as keyof typeof DEMO_IC50];
          const y = bottom + (top - bottom) / (1 + Math.pow(dose / ic50, hill[compound]));
          plate.push({ sample_id: hekVials[6].id, well: `${row}${i + 2}`, analyte: 'luminescence', value: Math.round(y * (1 + noise(0.035))), unit: 'RLU', compound, dose, dose_unit: 'µM', replicate: rep + 1 });
        });
      });
    }
    for (const row of 'ABCDEFGH') {
      plate.push({ sample_id: hekVials[6].id, well: `${row}1`, analyte: 'luminescence', value: Math.round(top * (1 + noise(0.03))), unit: 'RLU', compound: 'DMSO control', replicate: 1 });
      plate.push({ well: `${row}12`, analyte: 'luminescence', value: Math.round(350 * (1 + noise(0.1))), unit: 'RLU', compound: 'no cells', replicate: 1 });
    }
    createResultSet(J, { name: 'Viability screen plate 1', assay: 'CellTiter-Glo', run_date: day(-6), entry_id: entryIds[6], notes: 'HEK293, 72 h treatment. Column 1 is the DMSO control, column 12 has no cells.' }, plate);

    /* a line derived from a thawed vial, so the HEK293 family tree runs three levels deep */
    const gfpPlasmid = (db.prepare(`SELECT id, code FROM sample WHERE name = 'pcDNA3.1-GFP'`).get() as { id: number; code: string });
    const gfp = createSample(M, { type_id: CL, name: 'GFP-HEK293 stable pool', parent_id: hekVials[6].id, fields: { species: 'human', tissue: 'embryonic kidney', passage: 18, medium: 'DMEM + 10% FBS + 500 µg/mL G418', frozen_on: day(-3) }, location_id: box2.id, position: 'G1', quantity: 1, unit: 'vial', notes: `Stable pool made from ${hekVials[6].code} with ${gfpPlasmid.code}. Not clonal.` });
    backdate('sample', gfp.id, -3);
    const gfpVials = aliquot(M, gfp.id, { count: 3, quantity_each: 1, unit: 'vial', location_id: box2.id });
    for (const k of gfpVials) { updateSample(M, k.id, { fields: { passage: 19, frozen_on: day(-3) } }); backdate('sample', k.id, -3); }

    /* lysates made from the liver pieces, and the protein assay that measured them */
    const pieces = db.prepare('SELECT id, code FROM sample WHERE parent_id = ? ORDER BY id').all(liver.id) as { id: number; code: string }[];
    const lysates = pieces.slice(0, 2).map((piece, i) => {
      const l = createSample(J, { type_id: TS, name: `Liver M-042 lysate ${i + 1}, RIPA`, parent_id: piece.id, fields: { organism: 'Mus musculus', organ: 'liver', donor: 'M-042', collected_on: day(-45), preservation: 'fresh frozen' }, location_id: box3.id, position: `C${i + 1}`, quantity: 400, unit: 'µL', notes: 'Cleared lysate in RIPA buffer with protease inhibitors.' });
      updateSample(J, piece.id, { status: 'depleted', quantity: 0 });
      backdate('sample', l.id, -7);
      return l;
    });
    const later: [Ctx, string, number, string, number[]][] = [
      [M, 'Transfected HEK293 with the GFP plasmid', -12, `Transfected cells from ${hekVials[6].code} with ${gfpPlasmid.code} using Lipofectamine 3000 in a 6-well plate. Started G418 selection at 500 µg/mL after 48 hours.`, [hekVials[6].id, gfpPlasmid.id]],
      [J, 'Protein extraction from liver M-042', -7, `Homogenised ${pieces.slice(0, 2).map((x) => x.code).join(' and ')} in RIPA buffer on ice, cleared at 14,000 g for 15 minutes and kept the supernatants as ${lysates.map((l) => l.code).join(' and ')}. Protein was measured with the BCA kit, plate attached as a result set.`, [...pieces.slice(0, 2).map((x) => x.id), ...lysates.map((l) => l.id)]],
      [M, 'Froze down the GFP-HEK293 pool', -3, `Most cells were green under the microscope after nine days of selection. Froze ${gfpVials.length} vials at passage 19 and kept one flask in culture.`, [gfp.id, ...gfpVials.map((k) => k.id)]],
    ];
    const laterIds = later.map(([who, title, offset, body, sampleIds]) => {
      const e = createEntry(who, { title, entry_date: day(offset), body_md: body, sample_ids: sampleIds });
      backdate('entry', e.id, offset);
      lockEntry(who, e.id, { password: pw.get(who) });
      return e.id;
    });
    // a BCA plate as it comes off the reader: standards in duplicate, each lysate in triplicate at a 1:10 dilution
    const bca: ResultRowInput[] = [];
    [0, 125, 250, 500, 750, 1000, 1500, 2000].forEach((conc, i) => {
      ['A', 'B'].forEach((row, rep) => bca.push({ well: `${row}${i + 1}`, analyte: 'absorbance', value: Math.round((0.09 + conc * 0.00055 + noise(0.008)) * 1000) / 1000, unit: 'A562', compound: `BSA standard ${conc} µg/mL`, replicate: rep + 1 }));
    });
    lysates.forEach((l, i) => {
      [1, 2, 3].forEach((col, rep) => bca.push({ sample_id: l.id, well: `${'CD'[i]}${col}`, analyte: 'absorbance', value: Math.round((0.09 + [820, 640][i]! * 0.00055 + noise(0.008)) * 1000) / 1000, unit: 'A562', compound: 'lysate, diluted 1:10', replicate: rep + 1 }));
    });
    createResultSet(J, { name: 'BCA protein assay, liver lysates', assay: 'BCA', run_date: day(-7), entry_id: laterIds[1], notes: 'Rows A and B are the BSA standards. Rows C and D are the two lysates, diluted 1:10.' }, bca);

    /* a starter dashboard that works with no language model */
    const dash = createDashboard(D, 'Lab overview');
    pinView(D, dash.id, {
      title: 'At a glance',
      queries: [{ id: 'q', sql: `SELECT (SELECT count(*) FROM sample WHERE status != 'discarded') samples, (SELECT count(*) FROM sample s JOIN sample_type t ON t.id = s.type_id WHERE t.is_inventory = 1 AND s.status != 'discarded' AND s.expires_on < date('now')) expired, (SELECT count(*) FROM sample s JOIN sample_type t ON t.id = s.type_id WHERE t.is_inventory = 1 AND s.status != 'discarded' AND s.low_stock_at IS NOT NULL AND s.quantity <= s.low_stock_at) low_stock, (SELECT count(*) FROM entry WHERE entry_date >= date('now', '-30 days')) entries_30d` }],
      blocks: [{ type: 'stats', query: 'q', tiles: [{ label: 'Samples in storage', field: 'samples', format: 'integer' }, { label: 'Expired reagents', field: 'expired', format: 'integer' }, { label: 'Low on stock', field: 'low_stock', format: 'integer' }, { label: 'Notebook entries, last 30 days', field: 'entries_30d', format: 'integer' }] }],
    });
    pinView(D, dash.id, {
      title: 'Reagents expiring within 30 days',
      queries: [{ id: 'q', sql: `SELECT s.code, s.name, s.lot, s.expires_on, s.quantity, s.unit FROM sample s JOIN sample_type t ON t.id = s.type_id WHERE t.is_inventory = 1 AND s.status != 'discarded' AND s.expires_on <= date('now', '+30 days') ORDER BY s.expires_on` }],
      blocks: [{ type: 'table', query: 'q', columns: [{ field: 'code', label: 'Code', format: 'sample' }, { field: 'name', label: 'Reagent' }, { field: 'lot', label: 'Lot' }, { field: 'expires_on', label: 'Expires', format: 'date' }, { field: 'quantity', label: 'Quantity', format: 'number' }, { field: 'unit', label: 'Unit' }] }],
    });
    pinView(D, dash.id, {
      title: 'Samples by type',
      queries: [{ id: 'q', sql: `SELECT t.name sample_type, count(*) samples FROM sample s JOIN sample_type t ON t.id = s.type_id WHERE s.status != 'discarded' GROUP BY t.name ORDER BY samples DESC` }],
      blocks: [{ type: 'chart', query: 'q', mark: 'bar', x: { field: 'sample_type', kind: 'nominal', label: 'Sample type', sort: 'by_value' }, y: { field: 'samples', kind: 'quantitative', label: 'Samples' } }],
    });
    pinView(D, dash.id, {
      title: 'Box 1 - HEK293',
      queries: [{ id: 'q', sql: `SELECT id FROM sample WHERE location_id = ${box1.id} AND status = 'available'` }],
      blocks: [{ type: 'box', location_id: box1.id, highlight: { query: 'q', field: 'id' } }],
    });

    /* the use log, the order list, a template and a review */
    // use-log events carry the day they happened, not the day the demo was loaded
    const event = (who: Ctx, sampleId: number, offset: number, input: { kind: 'thaw' | 'note'; note: string }) => {
      const ev = recordEvent(who, sampleId, input);
      run(db, 'UPDATE sample_event SET at = ? WHERE id = ?', new Date(Date.now() + offset * 86400_000).toISOString(), ev.event.id);
    };
    event(M, hekVials[0].id, -55, { kind: 'thaw', note: 'Thawed for expansion.' });
    event(M, hekVials[6].id, -16, { kind: 'thaw', note: 'Thawed for the viability screen.' });
    event(J, liver.id, -44, { kind: 'thaw', note: 'Brought to -20 °C for sectioning, then back on dry ice.' });
    event(J, liver.id, -44, { kind: 'note', note: 'Slight freezer burn on one edge. Trimmed before sectioning.' });
    const reagent = (name: string) => (db.prepare('SELECT id FROM sample WHERE name = ?').get(name) as { id: number } | undefined)?.id;
    const ordered = [reagent('Opti-MEM'), reagent('Lipofectamine 3000')].filter((x): x is number => x != null);
    ordered.forEach((id, i) => { const o = requestOrder(D, { sample_id: id, quantity: i === 0 ? 2 : 1.5, note: 'From the week 47 stock check.' }); if (i === 0) setOrderStatus(D, o.id, 'ordered'); });
    requestOrder(J, { name: 'Cryovials, 2 mL, sterile', supplier: 'Corning', catalog_number: '430659', quantity: 500, unit: 'pcs' });
    // one order that has already arrived, booked in as a new lot
    const ctgKit = reagent('CellTiter-Glo');
    if (ctgKit != null) {
      const o = requestOrder(D, { sample_id: ctgKit, quantity: 1, note: 'From the week 47 stock check.' });
      setOrderStatus(D, o.id, 'ordered');
      receiveOrder(J, o.id, { quantity: 1, lot: 'L0000588', expires_on: day(420) });
    }
    saveTemplate(D, { name: 'Cell thaw record', body_md: '## Vial\n\nCode: \nPassage: \n\n## Thaw\n\n- Time out of the freezer: \n- Medium: \n- Flask: \n\n## Viability\n\n| Count | Live | Dead | Viability |\n| --- | --- | --- | --- |\n| 1 |  |  |  |\n\n## Notes\n' });
    saveTemplate(D, { name: 'Weekly stock check', body_md: '## Expired\n\n## Running low\n\n## Ordered\n\n## Notes\n' });
    reviewEntry(M, entryIds[6], { password: pw.get(M), comment: 'Raw file and plate layout checked against the result set.' });
    /* equipment, training, a deviation and a change request */
    const A: Ctx = { ...D, actor: { ...D.actor, role: 'admin' } };
    const reader = createEquipment(D, { name: 'Plate reader', kind: 'Plate reader', manufacturer: 'BMG Labtech', model: 'CLARIOstar Plus', serial: '430-2871', location_id: room.id });
    const pipette = createEquipment(M, { name: 'Pipette P200', kind: 'Pipette', manufacturer: 'Gilson', model: 'Pipetman P200', serial: 'KL45127', location_id: room.id });
    const incubator = createEquipment(D, { name: 'CO2 incubator 1', kind: 'Incubator', manufacturer: 'Thermo Scientific', model: 'Heracell 150i', serial: '41988123', location_id: room.id });
    createEquipment(D, { name: 'Freezer A (-80 °C)', kind: 'Freezer', manufacturer: 'Eppendorf', model: 'CryoCube F570', serial: 'F570-10442', location_id: freezer.id, notes: 'Temperature alarm goes to the facility desk.' });
    const sched = (who: Ctx, eq: { id: number }, kind: string, name: string, interval: number, lastDone: number, result?: string, certificate?: string) => {
      const e = addSchedule(who, eq.id, { kind, name, interval_days: interval, next_due: day(lastDone) });
      return logEquipmentEvent(who, eq.id, { schedule_id: e.schedules.find((x) => x.name === name)!.id, performed_on: day(lastDone), result, certificate, performed_by: certificate ? 'Service engineer' : undefined });
    };
    sched(D, reader, 'calibration', 'Annual calibration', 365, -345, 'pass', 'CAL-2025-1187');
    sched(J, reader, 'verification', 'Luminescence check plate', 30, -12, 'pass');
    sched(M, pipette, 'calibration', 'Gravimetric calibration', 180, -186, 'adjusted', 'PIP-0623');
    sched(D, incubator, 'verification', 'CO2 and temperature check', 90, -40, 'pass');
    sched(D, incubator, 'maintenance', 'Clean and change the HEPA filter', 180, -100);
    recordTraining(A, { user_id: maria.id, protocol_id: thaw.id, trained_on: day(-200) }, { password: DEMO_PASSWORD, comment: 'Shown and watched once.' });
    recordTraining(A, { user_id: jun.id, protocol_id: thaw.id, trained_on: day(-150) }, { password: DEMO_PASSWORD });
    recordTraining(A, { user_id: jun.id, protocol_id: ctg.id, trained_on: day(-351), expires_on: day(14) }, { password: DEMO_PASSWORD, comment: 'Yearly refresher.' });
    recordTraining(A, { user_id: maria.id, protocol_id: ctg.id, trained_on: day(-90), expires_on: day(275) }, { password: DEMO_PASSWORD });
    const dev = raiseDeviation(M, {
      title: 'Pipette P200 used after its calibration date', occurred_on: day(-3), severity: 'minor', equipment_id: pipette.id,
      description: 'The gravimetric calibration of the P200 fell due last week. The pipette was used for the compound dilutions on Monday before anyone noticed.',
    });
    addAction(M, dev.id, { kind: 'correction', description: 'Calibrate the P200 and compare with the last result. Repeat the dilutions if it is out of tolerance.', owner_id: jun.id, due_on: day(4) });
    addAction(D, dev.id, { kind: 'preventive', description: 'Look at the Today page for due equipment at the Monday meeting.', owner_id: demo.id, due_on: day(10) });
    const closed = raiseDeviation(J, {
      title: 'Freezer A door left ajar overnight', occurred_on: day(-41), severity: 'major',
      description: 'The door of Freezer A was not latched. The display showed -61 °C at 07:40. The alarm did not reach anyone.',
      root_cause: 'The latch needs a firm push when the top shelf is full. The alarm contact list still named a colleague who has left.',
    });
    addAction(J, closed.id, { kind: 'correction', description: 'Check every box on the top shelf for thawed vials.', owner_id: jun.id, due_on: day(-40) });
    addAction(D, closed.id, { kind: 'corrective', description: 'Update the alarm contact list and test the alarm.', owner_id: demo.id, due_on: day(-34) });
    const acts = db.prepare('SELECT id FROM capa_action WHERE deviation_id = ? ORDER BY id').all(closed.id) as { id: number }[];
    resolveAction(J, acts[0]!.id, { status: 'done', outcome: 'All vials frozen solid. Nothing discarded.' });
    resolveAction(D, acts[1]!.id, { status: 'done', outcome: 'List updated. Test alarm reached two phones within a minute.' });
    closeDeviation(A, closed.id, { password: DEMO_PASSWORD, comment: 'No sample affected.' });
    requestChange(M, {
      protocol_id: thaw.id, title: 'Count cells before seeding', retraining: false,
      reason: 'Two thaws last month were seeded too thin because the vial held fewer cells than the label said.',
      impact: 'Adds five minutes to a thaw. No effect on entries already written.',
      proposed_body_md: `${(db.prepare('SELECT body_md FROM protocol_version WHERE protocol_id = ? ORDER BY version DESC LIMIT 1').get(thaw.id) as { body_md: string }).body_md}\n\nBefore seeding, count the cells with trypan blue and write the viability into the entry.`,
    });
    // marks this database as the demo lab: with no model connected, Ask replays recorded answers for it
    setSetting(db, 'demo_lab', true);
    return { username: DEMO_USER, password: DEMO_PASSWORD };
  });
}
