import { describe, it, expect } from 'vitest';
import { isSecretKey } from './secret-key';

describe('isSecretKey', () => {
  it('matches secret fields of the payment, email, LLM, storage and Browser Rendering configs', () => {
    for (const name of [
      'secretKey', 'clientSecret', 'client_secret', 'appSecret', 'app_secret', 'webhookSecret', 'webhook-secret',
      'apiKey', 'api_key', 'apikey', 'APIKEY', 'apiToken', 'api_token', 'access_token', 'accessToken', 'refreshToken',
      'secretAccessKey', 'privateKey', 'private_key', 'password', 'smtpPassword', 'passwd', 'credentials',
      'client_credentials', 'credentialsEnc', 'totpSecret', 'totpSeed', 'token', 'bearerToken', 'serviceAccountKey',
    ]) {
      expect(isSecretKey(name), name).toBe(true);
    }
  });

  it('leaves identifiers and ordinary settings alone', () => {
    for (const name of [
      'publishableKey', 'clientId', 'client_id', 'appId', 'accountId', 'accessKeyId', 'apiBaseUrl', 'mode',
      'model', 'maxTokens', 'fromEmail', 'keyName', 'softDescriptor', 'enableCardFields', 'webhook_url',
    ]) {
      expect(isSecretKey(name), name).toBe(false);
    }
  });
});
