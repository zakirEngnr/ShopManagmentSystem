import { parse } from '../middleware/validate.js';
import * as settingService from '../services/setting.service.js';

export async function get(req, res, next) {
  try {
    const key = String(req.params?.key ?? '').trim();
    if (!key) {
      return res.status(400).json({ ok: false, error: { message: 'Setting key is required' } });
    }
    const value = await settingService.getSetting(key);
    res.json({ ok: true, key, value });
  } catch (err) {
    next(err);
  }
}

export async function update(req, res, next) {
  try {
    const key = String(req.params?.key ?? '').trim();
    if (!key) {
      return res.status(400).json({ ok: false, error: { message: 'Setting key is required' } });
    }
    // The value is passed through unchanged: "timezone" is a string, while
    // "shopProfile" is a JSON object. The service validates it per key.
    const stored = await settingService.setSetting(key, req.body?.value);
    res.json({ ok: true, key, value: stored });
  } catch (err) {
    next(err);
  }
}

export async function getTimezone(req, res, next) {
  try {
    const tz = await settingService.getTimezone();
    res.json({ ok: true, timezone: tz });
  } catch (err) {
    next(err);
  }
}

export async function updateTimezone(req, res, next) {
  try {
    const value = String(req.body?.value ?? req.body?.timezone ?? '').trim();
    const stored = await settingService.setSetting('timezone', value);
    res.json({ ok: true, timezone: stored });
  } catch (err) {
    next(err);
  }
}

export default { get, update, getTimezone, updateTimezone };