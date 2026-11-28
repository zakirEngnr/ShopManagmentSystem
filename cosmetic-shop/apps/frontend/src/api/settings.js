import client from './client.js';

/**
 * Load the shop profile.
 *
 * The backend answers with the defaults until a profile has been saved, so the
 * caller always receives a complete object.
 *
 * @returns {Promise<object>} { name, address, phone, footer, receiptWidth }
 */
export async function fetchShopProfile() {
  const res = await client.get('/settings/shopProfile');
  const body = res.data;
  if (!body || body.ok !== true || !body.value || typeof body.value !== 'object') {
    throw new Error('Invalid shop profile response from server.');
  }
  return body.value;
}

/**
 * Save the shop profile.
 *
 * @param {object} profile - { name, address, phone, footer, receiptWidth }
 * @returns {Promise<object>} the stored profile.
 */
export async function saveShopProfile(profile) {
  const res = await client.put('/settings/shopProfile', { value: profile });
  const body = res.data;
  if (!body || body.ok !== true || !body.value || typeof body.value !== 'object') {
    throw new Error('Invalid shop profile response from server.');
  }
  return body.value;
}

export default { fetchShopProfile, saveShopProfile };