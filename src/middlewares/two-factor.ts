/**
 * Two-factor login gate for the admin panel (see src/plugins/two-factor).
 *
 * Signing in (POST /admin/login) and setting a new password from the emailed
 * link (POST /admin/reset-password, which also signs you in) need the 6-digit
 * code from the user's authenticator app, or a backup code, once they have
 * turned two-factor login on. The admin login page sends it as `twoFactorCode`
 * after asking for it (src/admin/extensions/two-factor/login-prompt.js).
 *
 * A wrong password is left to Strapi to answer as usual, so the code is only
 * asked for after the password is right.
 */
import type { Core } from '@strapi/strapi';

const GATED = new Set(['/admin/login', '/admin/reset-password']);

function deny(ctx: any, name: string, message: string) {
  ctx.status = 400;
  ctx.body = { data: null, error: { status: 400, name, message, details: {} } };
}

async function findUser(strapi: Core.Strapi, ctx: any, body: any) {
  if (ctx.path === '/admin/login') {
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    if (!email || typeof body.password !== 'string') return null;
    const user = await strapi.db.query('admin::user').findOne({ where: { email: { $eqi: email } } });
    if (!user?.password) return null;
    const ok = await strapi.service('admin::auth').validatePassword(body.password, user.password);
    return ok ? user : null;
  }
  const token = typeof body.resetPasswordToken === 'string' ? body.resetPasswordToken : '';
  if (!token) return null;
  return strapi.db.query('admin::user').findOne({ where: { resetPasswordToken: token } });
}

export default (_config: unknown, { strapi }: { strapi: Core.Strapi }) => {
  return async (ctx: any, next: () => Promise<void>) => {
    if (ctx.method !== 'POST' || !GATED.has(ctx.path)) return next();

    const body = ctx.request.body || {};
    const code = typeof body.twoFactorCode === 'string' ? body.twoFactorCode : '';
    delete body.twoFactorCode; // Strapi's own validation doesn't expect it

    const twoFactor = strapi.plugin('two-factor')?.service('twoFactor');
    if (!twoFactor) return next();

    const user = await findUser(strapi, ctx, body);
    if (!user || !(await twoFactor.isEnabled(user.id))) return next();

    if (!code) {
      return deny(ctx, 'TwoFactorRequired', 'Enter the 6-digit code from your authenticator app.');
    }
    const result = await twoFactor.verifyLogin(user.id, code);
    if (result === 'locked') {
      return deny(ctx, 'TwoFactorLocked', 'Too many wrong codes. Wait 10 minutes and try again.');
    }
    if (result !== 'ok') {
      return deny(ctx, 'TwoFactorInvalid', 'That code is not correct. Try the newest code.');
    }
    return next();
  };
};
