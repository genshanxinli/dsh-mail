import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_POP3_HOST = 'pophz.qiye.163.com';
export const DEFAULT_POP3_PORT = 995;
export const DEFAULT_SMTP_HOST = 'smtphz.qiye.163.com';
export const DEFAULT_SMTP_PORT = 465;

/**
 * Unwrap schemastery live config fields if present.
 */
export function unwrapValue(field) {
  if (field && typeof field === 'object' && typeof field.get === 'function') {
    return field.get();
  }
  return field;
}

export function resolveDshHome(env = process.env) {
  return env.DSH_HOME && env.DSH_HOME.trim()
    ? env.DSH_HOME.trim()
    : join(homedir(), '.dsh');
}

function readLocalConfigFile(dshHome) {
  const candidates = [
    join(dshHome, 'dsh-mail.json'),
    join(dshHome, 'mail.local.json'),
  ];
  for (const filePath of candidates) {
    try {
      if (!existsSync(filePath)) continue;
      const raw = readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        return { path: filePath, data: parsed };
      }
    } catch {
      // Ignore unreadable/malformed local config and continue to next source
    }
  }
  return { path: null, data: {} };
}

function pickString(...values) {
  for (const v of values) {
    const val = unwrapValue(v);
    if (typeof val === 'string' && val.trim() !== '') {
      return val.trim();
    }
  }
  return '';
}

function pickNumber(fallback, ...values) {
  for (const v of values) {
    const val = unwrapValue(v);
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      return val;
    }
    if (typeof val === 'string' && val.trim() !== '') {
      const n = Number(val.trim());
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  return fallback;
}

function pickBoolean(fallback, ...values) {
  for (const v of values) {
    const val = unwrapValue(v);
    if (typeof val === 'boolean') return val;
    if (typeof val === 'string') {
      const lower = val.trim().toLowerCase();
      if (lower === 'true' || lower === '1') return true;
      if (lower === 'false' || lower === '0') return false;
    }
  }
  return fallback;
}

/**
 * Resolve runtime mail configuration.
 * Priority: plugin config > environment variables > ~/.dsh/dsh-mail.json > defaults.
 */
export function resolveMailConfig(pluginConfig = {}, env = process.env) {
  const dshHome = resolveDshHome(env);
  const localFile = readLocalConfigFile(dshHome);
  const local = localFile.data;

  const email = pickString(
    pluginConfig.email,
    env.DSH_MAIL_USER,
    env.DSH_MAIL_EMAIL,
    local.email,
    local.user,
  );
  const password = pickString(
    pluginConfig.password,
    pluginConfig.authCode,
    env.DSH_MAIL_PASS,
    env.DSH_MAIL_AUTH_CODE,
    local.password,
    local.authCode,
  );

  const pop3Host = pickString(
    pluginConfig.pop3Host,
    env.DSH_MAIL_POP3_HOST,
    local.pop3Host,
  ) || DEFAULT_POP3_HOST;

  const pop3Port = pickNumber(
    DEFAULT_POP3_PORT,
    pluginConfig.pop3Port,
    env.DSH_MAIL_POP3_PORT,
    local.pop3Port,
  );

  const pop3Tls = pickBoolean(
    true,
    pluginConfig.pop3Tls,
    env.DSH_MAIL_POP3_TLS,
    local.pop3Tls,
  );

  const smtpHost = pickString(
    pluginConfig.smtpHost,
    env.DSH_MAIL_SMTP_HOST,
    local.smtpHost,
  ) || DEFAULT_SMTP_HOST;

  const smtpPort = pickNumber(
    DEFAULT_SMTP_PORT,
    pluginConfig.smtpPort,
    env.DSH_MAIL_SMTP_PORT,
    local.smtpPort,
  );

  const smtpTls = pickBoolean(
    true,
    pluginConfig.smtpTls,
    env.DSH_MAIL_SMTP_TLS,
    local.smtpTls,
  );

  const cacheDir = pickString(
    pluginConfig.cacheDir,
    env.DSH_MAIL_CACHE_DIR,
    local.cacheDir,
  ) || join(dshHome, 'cache', 'dsh-mail');

  const attachmentDir = pickString(
    pluginConfig.attachmentDir,
    env.DSH_MAIL_ATTACHMENT_DIR,
    local.attachmentDir,
  ) || join(cacheDir, 'attachments');

  const defaultPageSize = pickNumber(
    20,
    pluginConfig.defaultPageSize,
    local.defaultPageSize,
  );

  const timeoutMs = pickNumber(
    30_000,
    pluginConfig.timeoutMs,
    local.timeoutMs,
  );

  const rejectUnauthorized = pickBoolean(
    true,
    pluginConfig.rejectUnauthorized,
    local.rejectUnauthorized,
  );

  return {
    email,
    password,
    pop3Host,
    pop3Port,
    pop3Tls,
    smtpHost,
    smtpPort,
    smtpTls,
    cacheDir,
    attachmentDir,
    defaultPageSize,
    timeoutMs,
    rejectUnauthorized,
    localConfigPath: localFile.path,
  };
}

export function assertCredentials(cfg) {
  if (!cfg.email || !cfg.password) {
    throw new Error(
      'dsh-mail credentials not configured. Provide email & password/authCode via plugin Config, ' +
      'DSH_MAIL_USER / DSH_MAIL_PASS env vars, or ~/.dsh/dsh-mail.json.',
    );
  }
}
