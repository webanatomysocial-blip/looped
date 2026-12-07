// Synthetic HRMS export used by the tests and by the admin screen while real import is disabled.
// Invented people only; every case the mapping has to handle.
import type { HrmsSource } from './identityMapping';

export const SYNTHETIC_SOURCE: HrmsSource = {
  origin: 'synthetic',
  employees: [
    { legacy_id: 101, name: 'Asha Rao', email: 'asha@co.test', active: true },
    { legacy_id: 102, name: 'Ravi Kumar', email: 'ravi@co.test', active: true },          // Loop has him under another email
    { legacy_id: 103, name: 'Priya Shah', email: 'PRIYA@co.test ', active: true },        // clean match (case/space differ)
    { legacy_id: 104, name: 'Karan Mehta', email: 'karan@co.test', active: true },        // not in Loop at all
    { legacy_id: 105, name: 'Neha Gupta', email: 'neha@co.test', active: true },          // two HRMS rows share an email
    { legacy_id: 106, name: 'N. Gupta', email: 'neha@co.test', active: false },
    { legacy_id: 107, name: 'Old Employee', email: 'old@co.test', active: false },        // deleted, has history
    { legacy_id: 108, name: 'Never Worked', email: 'nw@co.test', active: false },         // deleted, no history
    { legacy_id: 109, name: 'Dup Id', email: 'dup1@co.test', active: true },              // legacy id twice
    { legacy_id: 109, name: 'Dup Id Two', email: 'dup2@co.test', active: true },
    { legacy_id: 111, name: 'Bob Client', email: 'bob@co.test', active: true },           // email belongs to a Loop *client*
    { legacy_id: 112, name: 'Asha Rao', email: 'asha.r2@co.test', active: true },         // a second Asha Rao
    { legacy_id: 113, name: 'Left Later', email: 'left@co.test', active: false },
  ],
  historyCounts: { 101: 50, 102: 40, 103: 35, 104: 10, 105: 5, 106: 3, 107: 30, 109: 2, 110: 12, 112: 8, 113: 4 }, // 110: user row deleted
};
