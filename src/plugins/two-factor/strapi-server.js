'use strict';

/**
 * Two-factor login for the admin panel, with an authenticator app (TOTP,
 * RFC 6238: Google Authenticator, Microsoft Authenticator, Authy, 1Password...).
 *
 * - Each admin user turns it on in Settings > Security > Two-factor login:
 *   scan a QR code, confirm with a code, save 10 one-time backup codes.
 * - Login and password reset then also need a 6-digit code (or a backup
 *   code); src/middlewares/two-factor.ts checks it before Strapi signs in.
 * - A super admin can switch it off for someone who lost their phone.
 *
 * The secret of each user is stored encrypted (AES-256-GCM) in Strapi's core
 * store, with a key derived from ADMIN_JWT_SECRET; backup codes are stored as
 * hashes. If ADMIN_JWT_SECRET ever changes, everyone has to set it up again
 * (a super admin can reset users; see resetUser).
 */

const crypto = require('crypto');
const qrcode = require('qrcode-generator');

const ISSUER = 'Shottyodhara Protidin';
const STEP_SECONDS = 30;
const DIGITS = 6;
const RECOVERY_CODES = 10;
const MAX_FAILURES = 5;
const LOCK_MS = 10 * 60 * 1000;
const SETUP_TTL_MS = 15 * 60 * 1000;
const SUPER_ADMIN = 'strapi-super-admin';

// ---- Base32 (RFC 4648), as authenticator apps expect ----------------------

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = ((value << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const clean = String(str).replace(/[\s=-]/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) throw new Error('Invalid base32');
    value = ((value << 5) | idx) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

// ---- TOTP ----------------------------------------------------------------

function hotp(key, counter) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  const bin = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(bin % 10 ** DIGITS).padStart(DIGITS, '0');
}

const currentStep = () => Math.floor(Date.now() / 1000 / STEP_SECONDS);

// The time step a code belongs to (allowing one step of clock drift either
// way), or null. Steps at or before lastStep were already used: no replays.
function matchTotp(secretB32, code, lastStep = -1) {
  if (!/^\d{6}$/.test(code)) return null;
  const key = base32Decode(secretB32);
  const now = currentStep();
  for (const step of [now, now - 1, now + 1]) {
    if (step <= lastStep) continue;
    const expected = Buffer.from(hotp(key, step));
    if (crypto.timingSafeEqual(expected, Buffer.from(code))) return step;
  }
  return null;
}

// ---- Secrets at rest -------------------------------------------------------

function encryptionKey() {
  const base = process.env.ADMIN_JWT_SECRET;
  if (!base) throw new Error('ADMIN_JWT_SECRET is not set');
  return Buffer.from(crypto.hkdfSync('sha256', base, 'shottyodhara-two-factor', 'totp-secret-encryption', 32));
}

function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ct = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), ct].map((b) => b.toString('base64')).join('.');
}

function decrypt(payload) {
  const [iv, tag, ct] = String(payload).split('.').map((s) => Buffer.from(s, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

const hashCode = (code) => crypto.createHash('sha256').update(normalizeRecovery(code)).digest('hex');
const normalizeRecovery = (code) => String(code).replace(/[\s-]/g, '').toLowerCase();

function newRecoveryCodes() {
  return Array.from({ length: RECOVERY_CODES }, () => {
    const raw = crypto.randomBytes(5).toString('hex'); // 10 hex characters
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  });
}

function qrSvg(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
}

// ---- Service ---------------------------------------------------------------

const failures = new Map(); // userId -> { count, until }

const service = ({ strapi }) => {
  const store = () => strapi.store({ type: 'plugin', name: 'two-factor' });
  const keyFor = (userId) => `user:${userId}`;

  const getState = async (userId) => (await store().get({ key: keyFor(userId) })) || {};
  const setState = (userId, value) => store().set({ key: keyFor(userId), value });

  const isLocked = (userId) => {
    const f = failures.get(String(userId));
    return !!(f && f.until && f.until > Date.now());
  };

  const noteFailure = (userId) => {
    const id = String(userId);
    const f = failures.get(id) || { count: 0, until: 0 };
    f.count += 1;
    if (f.count >= MAX_FAILURES) {
      f.until = Date.now() + LOCK_MS;
      f.count = 0;
      strapi.log.warn(`Two-factor: too many wrong codes for admin user ${id}, locked for 10 minutes`);
    }
    failures.set(id, f);
  };

  // Check a code against an enabled user's authenticator or backup codes.
  // Uses up a backup code, and remembers the time step so a code can't be reused.
  async function checkCode(userId, rawCode) {
    const state = await getState(userId);
    if (!state.enabled || !state.secret) return false;
    const code = String(rawCode || '').trim().replace(/\s/g, '');

    const step = matchTotp(decrypt(state.secret), code, state.lastStep ?? -1);
    if (step !== null) {
      await setState(userId, { ...state, lastStep: step });
      return true;
    }

    const hashed = hashCode(code);
    const remaining = state.recovery || [];
    if (normalizeRecovery(code).length === 10 && remaining.includes(hashed)) {
      await setState(userId, { ...state, recovery: remaining.filter((h) => h !== hashed) });
      strapi.log.info(`Two-factor: admin user ${userId} signed in with a backup code`);
      return true;
    }
    return false;
  }

  return {
    async isEnabled(userId) {
      return !!(await getState(userId)).enabled;
    },

    // For login: 'ok', 'invalid' or 'locked'.
    async verifyLogin(userId, code) {
      if (isLocked(userId)) return 'locked';
      if (await checkCode(userId, code)) {
        failures.delete(String(userId));
        return 'ok';
      }
      noteFailure(userId);
      return isLocked(userId) ? 'locked' : 'invalid';
    },

    async status(userId) {
      const state = await getState(userId);
      return {
        enabled: !!state.enabled,
        enabledAt: state.enabledAt || null,
        recoveryCodesLeft: (state.recovery || []).length,
      };
    },

    async startSetup(user) {
      const state = await getState(user.id);
      if (state.enabled) throw new Error('Two-factor login is already on');
      const secret = base32Encode(crypto.randomBytes(20));
      const label = encodeURIComponent(`${ISSUER}:${user.email}`);
      const otpauthUrl = `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(ISSUER)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
      await setState(user.id, { ...state, pending: encrypt(secret), pendingAt: Date.now() });
      return {
        secret: secret.match(/.{1,4}/g).join(' '),
        otpauthUrl,
        qrSvg: qrSvg(otpauthUrl),
      };
    },

    async confirmSetup(userId, code) {
      const state = await getState(userId);
      if (!state.pending || Date.now() - (state.pendingAt || 0) > SETUP_TTL_MS) {
        return { error: 'The setup expired. Start again.' };
      }
      const secret = decrypt(state.pending);
      const step = matchTotp(secret, String(code || '').trim());
      if (step === null) return { error: 'That code is not correct. Check the time on your phone and try the newest code.' };
      const recoveryCodes = newRecoveryCodes();
      await setState(userId, {
        enabled: true,
        enabledAt: new Date().toISOString(),
        secret: encrypt(secret),
        lastStep: step,
        recovery: recoveryCodes.map(hashCode),
      });
      strapi.log.info(`Two-factor: turned on for admin user ${userId}`);
      return { recoveryCodes };
    },

    async disable(userId, code) {
      if (isLocked(userId)) return { error: 'Too many wrong codes. Try again in 10 minutes.' };
      if (!(await checkCode(userId, code))) {
        noteFailure(userId);
        return { error: 'That code is not correct.' };
      }
      await store().delete({ key: keyFor(userId) });
      strapi.log.info(`Two-factor: turned off by admin user ${userId}`);
      return {};
    },

    async regenerateRecovery(userId, code) {
      if (isLocked(userId)) return { error: 'Too many wrong codes. Try again in 10 minutes.' };
      if (!(await checkCode(userId, code))) {
        noteFailure(userId);
        return { error: 'That code is not correct.' };
      }
      const state = await getState(userId);
      const recoveryCodes = newRecoveryCodes();
      await setState(userId, { ...state, recovery: recoveryCodes.map(hashCode) });
      return { recoveryCodes };
    },

    async listUsers() {
      const users = await strapi.db.query('admin::user').findMany({
        select: ['id', 'firstname', 'lastname', 'email', 'isActive'],
        orderBy: { firstname: 'asc' },
      });
      return Promise.all(users.map(async (u) => ({
        id: u.id,
        name: [u.firstname, u.lastname].filter(Boolean).join(' ') || u.email,
        email: u.email,
        active: !!u.isActive,
        ...(await this.status(u.id)),
      })));
    },

    async resetUser(userId, byUserId) {
      await store().delete({ key: keyFor(userId) });
      failures.delete(String(userId));
      strapi.log.warn(`Two-factor: turned off for admin user ${userId} by super admin ${byUserId}`);
    },
  };
};

// ---- Admin API (/two-factor/...) -------------------------------------------

async function isSuperAdmin(strapi, user) {
  let roles = user?.roles;
  if (!Array.isArray(roles)) {
    const full = await strapi.db.query('admin::user').findOne({ where: { id: user?.id }, populate: ['roles'] });
    roles = full?.roles || [];
  }
  return roles.some((r) => r.code === SUPER_ADMIN);
}

const controllers = {
  account: ({ strapi }) => {
    const tf = () => strapi.plugin('two-factor').service('twoFactor');
    const reply = (ctx, result) => {
      if (result && result.error) return ctx.badRequest(result.error);
      ctx.body = { data: result || {} };
    };
    return {
      async status(ctx) {
        ctx.body = { data: await tf().status(ctx.state.user.id) };
      },
      async setup(ctx) {
        try {
          ctx.body = { data: await tf().startSetup(ctx.state.user) };
        } catch (err) {
          return ctx.badRequest(err.message);
        }
      },
      async enable(ctx) {
        reply(ctx, await tf().confirmSetup(ctx.state.user.id, ctx.request.body?.code));
      },
      async disable(ctx) {
        reply(ctx, await tf().disable(ctx.state.user.id, ctx.request.body?.code));
      },
      async recovery(ctx) {
        reply(ctx, await tf().regenerateRecovery(ctx.state.user.id, ctx.request.body?.code));
      },
      async users(ctx) {
        if (!(await isSuperAdmin(strapi, ctx.state.user))) return ctx.forbidden('Only super admins can see this');
        ctx.body = { data: await tf().listUsers() };
      },
      async resetUser(ctx) {
        if (!(await isSuperAdmin(strapi, ctx.state.user))) return ctx.forbidden('Only super admins can do this');
        await tf().resetUser(ctx.params.id, ctx.state.user.id);
        ctx.body = { data: {} };
      },
    };
  },
};

const route = (method, path, handler) => ({
  method,
  path,
  handler: `account.${handler}`,
  config: { policies: ['admin::isAuthenticatedAdmin'] },
});

module.exports = () => ({
  register() {},
  bootstrap() {},
  services: { twoFactor: service },
  controllers,
  routes: {
    admin: {
      type: 'admin',
      routes: [
        route('GET', '/status', 'status'),
        route('POST', '/setup', 'setup'),
        route('POST', '/enable', 'enable'),
        route('POST', '/disable', 'disable'),
        route('POST', '/recovery-codes', 'recovery'),
        route('GET', '/users', 'users'),
        route('POST', '/users/:id/reset', 'resetUser'),
      ],
    },
  },
});
