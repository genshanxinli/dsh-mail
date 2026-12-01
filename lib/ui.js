import { Config as MailConfig } from './index.js';
import { registerMailRoutes } from './routes.js';

export const name = 'dsh-mail-ui';
export const inject = ['webServer'];
export const Config = MailConfig;

export function apply(ctx, config = {}) {
  registerMailRoutes(ctx, config);
}
