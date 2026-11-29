// Standalone audit tool policy.
//
// The money limits and the 25-column inventory are imported from the
// APPLICATION policy module (src/utils/financialPolicy.js) so there is exactly
// ONE definition. This tool keeps the "provisional" labelling because owner
// decision D2 has not been approved.
import {
  MAX_MONEY_RUPEES,
  MAX_MONEY_PAISA,
  MONETARY_COLUMNS,
} from '../../../src/utils/financialPolicy.js';

export const PROVISIONAL_MAX_MONEY_RUPEES = MAX_MONEY_RUPEES;
export const PROVISIONAL_MAX_MONEY_PAISA = MAX_MONEY_PAISA;

export const POLICY = Object.freeze({
  id: '2C-Option-A-provisional',
  provisional: true,
  maxMoneyRupees: MAX_MONEY_RUPEES,
  maxMoneyPaisa: MAX_MONEY_PAISA.toString(),
});

export { MONETARY_COLUMNS };
export const EXPECTED_MONETARY_COUNT = MONETARY_COLUMNS.length;

export default {
  POLICY,
  MONETARY_COLUMNS,
  EXPECTED_MONETARY_COUNT,
  PROVISIONAL_MAX_MONEY_RUPEES,
  PROVISIONAL_MAX_MONEY_PAISA,
};