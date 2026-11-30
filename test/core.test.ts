import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { history, verifyAudit } from '../src/server/audit.js';
import { login, userFromToken, updateUser, createUser } from '../src/server/auth.js';
import { all, run } from '../src/server/db.js';
import { addAttachment, addProtocolVersion, createEntry, createProtocol, getEntry, lockEntry, readAttachment, updateEntry } from '../src/server/notebook.js';
import { createResultSet, getResultSet } from '../src/server/results.js';
import { aliquot, boxContents, createLocation, createSample, createType, freeSlots, lineage, listSamples, moveSamples, sampleDetail, updateLocation, updateSample, updateType } from '../src/server/samples.js';
import { search } from '../src/server/search.js';
import { makeLab } from './helpers.js';

let lab: ReturnType<typeof makeLab>;
beforeAll(() => { lab = makeLab(); });
afterAll(() => lab.close());

describe('samples and storage', () => {
  let typeId: number, boxId: number, parentId: number;
  it('creates a type with a schema and validates fields', () => {
    const t = createType(lab.ctx, {
      name: 'Cell line', prefix: 'cl',
      schema: { type: 'object', properties: { species: { type: 'string', enum: ['human', 'mouse'] }, passage: { type: 'integer', title: 'Passage' }, frozen_on: { type: 'string', format: 'date' } }, required: ['species'] },
    });
    typeId = t.id;
    expect(t.prefix).toBe('CL');
    expect(() => createSample(lab.ctx, { type_id: typeId, name: 'HEK293', fields: {} })).toThrow(/species/);
    expect(() => createSample(lab.ctx, { type_id: typeId, name: 'HEK293', fields: { species: 'rat' } })).toThrow(/one of/);
    expect(() => createSample(lab.ctx, { type_id: typeId, name: 'HEK293', fields: { species: 'human', passage: '4.5' } })).toThrow(/whole number/);
    expect(() => createSample(lab.ctx, { type_id: typeId, name: 'HEK293', fields: { species: 'human', bogus: 1 } })).toThrow(/Unknown field/);
  });
  it('assigns codes and coerces values', () => {
    const s = createSample(lab.ctx, { type_id: typeId, name: 'HEK293', fields: { species: 'Human', passage: '12', frozen_on: '2026-10-01' }, quantity: 5, unit: 'mL' });
    parentId = s.id;
    expect(s.code).toBe('CL-0001');
    expect(s.fields).toEqual({ species: 'human', passage: 12, frozen_on: '2026-10-01' });
  });
  it('places samples in a box grid and refuses collisions', () => {
    const fr = createLocation(lab.ctx, { name: 'Freezer A', kind: 'freezer' });
    const box = createLocation(lab.ctx, { name: 'Box 1', kind: 'box', parent_id: fr.id, grid_rows: 2, grid_cols: 3 });
    boxId = box.id;
    updateSample(lab.ctx, parentId, { location_id: boxId, position: 'a01' });
    expect(sampleDetail(lab.db, parentId).location_path).toBe('Freezer A / Box 1');
    expect(sampleDetail(lab.db, parentId).position).toBe('A1');
    expect(() => createSample(lab.ctx, { type_id: typeId, name: 'x', fields: { species: 'mouse' }, location_id: boxId, position: 'A1' })).toThrow(/already taken/);
    expect(() => createSample(lab.ctx, { type_id: typeId, name: 'x', fields: { species: 'mouse' }, location_id: boxId, position: 'C1' })).toThrow(/outside/);
    expect(freeSlots(lab.db, boxId)).toEqual(['A2', 'A3', 'B1', 'B2', 'B3']);
  });
  it('aliquots into free slots, deducts from the parent and builds lineage', () => {
    const kids = aliquot(lab.ctx, parentId, { count: 3, quantity_each: 1, location_id: boxId, deduct_from_parent: true });
    expect(kids.map((k) => k.position)).toEqual(['A2', 'A3', 'B1']);
    expect(kids.map((k) => k.code)).toEqual(['CL-0002', 'CL-0003', 'CL-0004']);
    expect(sampleDetail(lab.db, parentId).quantity).toBe(2);
    const grand = aliquot(lab.ctx, kids[0].id, { count: 1 });
    const tree = lineage(lab.db, grand[0].id);
    expect(tree.root_id).toBe(parentId);
    expect(tree.nodes).toHaveLength(5);
    expect(tree.nodes.find((n) => n.focus)!.code).toBe('CL-0005');
    expect(() => aliquot(lab.ctx, parentId, { count: 10, location_id: boxId })).toThrow(/free slot/);
  });
  it('swaps two samples in one move', () => {
    const a = all<{ id: number }>(lab.db, `SELECT id FROM sample WHERE position = 'A2'`)[0].id;
    const b = all<{ id: number }>(lab.db, `SELECT id FROM sample WHERE position = 'A3'`)[0].id;
    moveSamples(lab.ctx, [{ id: a, location_id: boxId, position: 'A3' }, { id: b, location_id: boxId, position: 'A2' }]);
    const box = boxContents(lab.db, boxId);
    expect(box.cells.find((c) => c.position === 'A2')!.sample!.id).toBe(b);
    expect(history(lab.db, 'sample', a)[0].action).toBe('move');
  });
  it('discarding frees the slot and hides the sample from lists', () => {
    const victim = all<{ id: number }>(lab.db, `SELECT id FROM sample WHERE position = 'B1'`)[0].id;
    const before = listSamples(lab.db).total;
    updateSample(lab.ctx, victim, { status: 'discarded' });
    expect(freeSlots(lab.db, boxId)).toContain('B1');
    expect(listSamples(lab.db).total).toBe(before - 1);
    expect(listSamples(lab.db, { status: 'discarded' }).total).toBe(1);
  });
  it('refuses to shrink a grid under placed samples, to archive a full box, or to drop a used field', () => {
    expect(() => updateLocation(lab.ctx, boxId, { grid_rows: 1, grid_cols: 1 })).toThrow(/outside the new grid/);
    expect(() => updateLocation(lab.ctx, boxId, { archived: true })).toThrow(/empty/);
    expect(() => updateType(lab.ctx, typeId, { schema: { type: 'object', properties: { species: { type: 'string' } }, required: [] } })).toThrow(/holds data/);
  });
  it('finds samples by text and by subtree location', () => {
    expect(listSamples(lab.db, { q: 'hek' }).total).toBeGreaterThan(0);
    const fr = all<{ id: number }>(lab.db, `SELECT id FROM location WHERE name = 'Freezer A'`)[0].id;
    expect(listSamples(lab.db, { location_id: fr }).total).toBe(3);
    expect(search(lab.db, 'HEK293').some((h) => h.kind === 'sample')).toBe(true);
  });
});

describe('notebook, protocols, results, attachments', () => {
  it('versions protocols and pins an entry to the version it used', () => {
    const p = createProtocol(lab.ctx, { name: 'Thawing cells', body_md: '1. Warm medium\n2. Thaw vial' });
    const v1 = p.versions[0];
    const e = createEntry(lab.ctx, { title: 'Thaw HEK293', body_md: 'Thawed one vial, viability looked good.', protocol_version_id: v1.id, sample_ids: [1] });
    const p2 = addProtocolVersion(lab.ctx, p.id, { body_md: '1. Warm medium to 37 C\n2. Thaw vial', change_note: 'temperature' });
    expect(p2.versions[0].version).toBe(2);
    expect(getEntry(lab.db, e.id).protocol!.version).toBe(1);
    expect(() => addProtocolVersion(lab.ctx, p.id, { body_md: p2.versions[0].body_md })).toThrow(/Nothing changed/);
  });
  it('locks entries for good', () => {
    const e = createEntry(lab.ctx, { title: 'Day 2', body_md: 'draft' });
    updateEntry(lab.ctx, e.id, { body_md: 'final text' });
    addAttachment(lab.ctx, 'entry', e.id, '../../evil name.txt', 'text/plain', Buffer.from('hello'));
    lockEntry(lab.ctx, e.id, { password: 'correct horse' });
    expect(() => updateEntry(lab.ctx, e.id, { body_md: 'tamper' })).toThrow(/locked/);
    expect(() => addAttachment(lab.ctx, 'entry', e.id, 'late.txt', 'text/plain', Buffer.from('x'))).toThrow(/locked/);
    const a = getEntry(lab.db, e.id).attachments[0];
    expect(a.filename).toBe('evil name.txt');
    expect(readAttachment(lab.db, lab.dataDir, a.id).data.toString()).toBe('hello');
  });
  it('stores tidy results and links them to samples by code', () => {
    const rs = createResultSet(lab.ctx, { name: 'Viability run', assay: 'viability' }, [
      { sample_code: 'CL-0001', well: 'a01', analyte: 'viability', value: '92,5', unit: '%' },
      { sample_code: 'NOPE-1', well: 'A2', analyte: 'viability', value: 'n/a' },
    ]);
    expect(rs.unmatched_samples).toEqual(['NOPE-1']);
    const full = getResultSet(lab.db, rs.id);
    expect(full.rows[0]).toMatchObject({ sample_code: 'CL-0001', well: 'A1', value: 92.5 });
    expect(full.rows[1]).toMatchObject({ sample_id: null, value: null, text_value: 'n/a' });
  });
});

describe('audit trail and sign-in', () => {
  it('keeps a valid hash chain and refuses edits', () => {
    const v = verifyAudit(lab.db);
    expect(v.ok).toBe(true);
    expect(v.count).toBeGreaterThan(15);
    expect(() => run(lab.db, `UPDATE audit SET actor_name = 'mallory' WHERE id = 3`)).toThrow(/append-only/);
    expect(() => run(lab.db, 'DELETE FROM audit WHERE id = 3')).toThrow(/append-only/);
  });
  it('detects tampering done behind the triggers', () => {
    lab.db.exec('DROP TRIGGER audit_no_update');
    run(lab.db, `UPDATE audit SET after = '{"forged":true}' WHERE id = 4`);
    expect(verifyAudit(lab.db)).toMatchObject({ ok: false, brokenAt: 4 });
  });
  it('signs in, rejects bad passwords and protects the last admin', () => {
    const { token, user } = login(lab.db, 'ADA', 'correct horse');
    expect(userFromToken(lab.db, token)!.id).toBe(user.id);
    expect(() => login(lab.db, 'ada', 'wrong')).toThrow(/Wrong username/);
    expect(() => login(lab.db, 'nobody', 'whatever1')).toThrow(/Wrong username/);
    expect(() => updateUser(lab.ctx, user.id, { role: 'member' })).toThrow(/last active admin/);
    const bob = createUser(lab.ctx, { username: 'bob', display_name: 'Bob', password: 'longenough', role: 'member' });
    const s = login(lab.db, 'bob', 'longenough');
    updateUser(lab.ctx, bob.id, { active: false });
    expect(userFromToken(lab.db, s.token)).toBeNull();
    expect(all(lab.db, 'SELECT * FROM person').every((p) => !('pw_hash' in p))).toBe(true);
  });
});
