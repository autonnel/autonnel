export class BrowserRenderingNotConfiguredError extends Error {
  constructor() {
    super('Cloudflare Browser Rendering is not configured');
    this.name = 'BrowserRenderingNotConfiguredError';
  }
}

export class BrowserRenderingHttpError extends Error {
  readonly status: number;
  readonly body: string;
  readonly retryAfter: number | null;
  constructor(status: number, body: string, retryAfter: number | null = null) {
    super(`Browser Rendering HTTP ${status}: ${body.slice(0, 200)}`);
    this.name = 'BrowserRenderingHttpError';
    this.status = status;
    this.body = body;
    this.retryAfter = retryAfter;
  }
}

export class CloudflareChallengeError extends Error {
  constructor() {
    super('Source site returned a Cloudflare bot challenge');
    this.name = 'CloudflareChallengeError';
  }
}
