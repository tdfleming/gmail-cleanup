import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { execFile } from 'node:child_process';
import { OAuth2Client, type Credentials } from 'google-auth-library';
import { appPath } from './paths.js';


export const GMAIL_MODIFY_SCOPE = 'https://www.googleapis.com/auth/gmail.modify';
export const SCOPES = [GMAIL_MODIFY_SCOPE];

const DEFAULT_CREDENTIALS_PATH = appPath('credentials.json');
const DEFAULT_TOKEN_PATH = appPath('token.json');
const AUTH_TIMEOUT_MS = 5 * 60 * 1000;

interface GoogleClientCredentialsFile {
  installed?: {
    client_id: string;
    client_secret: string;
    redirect_uris?: string[];
  };
  web?: {
    client_id: string;
    client_secret: string;
    redirect_uris?: string[];
  };
}

export interface AuthorizeOptions {
  credentialsPath?: string;
  tokenPath?: string;
  reauth?: boolean;
  /**
   * Called with the Google consent URL when a browser sign-in is required.
   * Defaults to printing the URL to the console.
   */
  onAuthUrl?: (authUrl: string, redirectUri: string) => void;
  /** Receives informational messages. Defaults to console.log / console.error. */
  log?: AuthLogger;
}

export type AuthLogger = (message: string, level: 'info' | 'warn') => void;

const consoleLogger: AuthLogger = (message, level) => {
  if (level === 'warn') console.error(message);
  else console.log(message);
};

function printAuthUrl(authUrl: string, redirectUri: string): void {
  console.log('\nAuthorize this CLI in your browser to access Gmail (scope: gmail.modify):');
  console.log(`\n  ${authUrl}\n`);
  console.log(`Waiting for OAuth callback on ${redirectUri}...`);
}

async function readCredentialsFile(credentialsPath: string): Promise<{
  clientId: string;
  clientSecret: string;
  isWebClient: boolean;
  redirectUris: string[];
}> {
  let raw: string;
  try {
    raw = await fs.readFile(credentialsPath, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      throw new Error(
        `Missing OAuth credentials file at ${credentialsPath}.\n` +
          `Download your Desktop App OAuth client JSON from Google Cloud Console and save it at that path.\n` +
          `See the README ("Google Cloud Console OAuth Setup") for step-by-step instructions.`
      );
    }
    throw err;
  }

  let parsed: GoogleClientCredentialsFile;
  try {
    parsed = JSON.parse(raw) as GoogleClientCredentialsFile;
  } catch {
    throw new Error(`Invalid JSON in ${credentialsPath}. Re-download credentials.json from Google Cloud Console.`);
  }

  const config = parsed.installed ?? parsed.web;
  if (!config?.client_id || !config?.client_secret) {
    throw new Error(
      `Invalid credentials format in ${credentialsPath}. Expected "installed" (Desktop App) credentials with client_id and client_secret.`
    );
  }

  return {
    clientId: config.client_id,
    clientSecret: config.client_secret,
    isWebClient: !parsed.installed && Boolean(parsed.web),
    redirectUris: config.redirect_uris ?? [],
  };
}

async function readSavedToken(tokenPath: string): Promise<Credentials | null> {
  try {
    const raw = await fs.readFile(tokenPath, 'utf8');
    return JSON.parse(raw) as Credentials;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      return null;
    }
    throw new Error(`Failed to read ${tokenPath}: ${(err as Error).message}. Run with --reauth to recreate it.`);
  }
}

async function saveToken(tokenPath: string, tokens: Credentials): Promise<void> {
  let existing: Credentials = {};
  try {
    const raw = await fs.readFile(tokenPath, 'utf8');
    existing = JSON.parse(raw) as Credentials;
  } catch {
    // No existing token or unreadable; overwrite cleanly.
  }

  // Preserve refresh_token if Google's refresh response omits it.
  const merged: Credentials = {
    ...existing,
    ...tokens,
    refresh_token: tokens.refresh_token ?? existing.refresh_token,
  };

  await fs.writeFile(tokenPath, `${JSON.stringify(merged, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
}

function hasRequiredScope(tokens: Credentials): boolean {
  if (!tokens.scope) {
    return true;
  }
  return tokens.scope.split(/\s+/).includes(GMAIL_MODIFY_SCOPE);
}

function tryOpenBrowser(url: string): void {
  const platform = process.platform;
  if (platform === 'darwin') {
    execFile('open', [url], () => {});
  } else if (platform === 'linux') {
    execFile('xdg-open', [url], () => {});
  } else if (platform === 'win32') {
    // Not `cmd /c start`: cmd treats the `&` separators in the OAuth URL as command separators.
    execFile('rundll32', ['url.dll,FileProtocolHandler', url], () => {});
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

async function runLoopbackOAuthFlow(
  clientId: string,
  clientSecret: string,
  onAuthUrl: (authUrl: string, redirectUri: string) => void,
  preferredRedirectUri?: string
): Promise<OAuth2Client> {
  let fixedPort = 0;
  let callbackPath = '/oauth2callback';

  if (preferredRedirectUri) {
    try {
      const parsed = new URL(preferredRedirectUri);
      if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
        if (parsed.port) {
          fixedPort = Number(parsed.port);
        }
        if (parsed.pathname && parsed.pathname !== '/') {
          callbackPath = parsed.pathname;
        }
      }
    } catch {
      // Ignore malformed redirect URI and use ephemeral loopback port.
    }
  }

  const state = crypto.randomBytes(16).toString('hex');

  return new Promise<OAuth2Client>((resolve, reject) => {
    let settled = false;
    let oauth2Client: OAuth2Client | null = null;
    let timer: NodeJS.Timeout | null = null;

    const cleanup = (server: http.Server) => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      server.closeAllConnections?.();
      server.close();
    };

    const fail = (server: http.Server, error: Error) => {
      if (settled) return;
      settled = true;
      cleanup(server);
      reject(error);
    };

    const succeed = (server: http.Server, client: OAuth2Client) => {
      if (settled) return;
      settled = true;
      cleanup(server);
      resolve(client);
    };

    const server = http.createServer(async (req, res) => {
      if (!req.url) {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('Missing request URL');
        return;
      }

      const requestUrl = new URL(req.url, 'http://127.0.0.1');
      if (requestUrl.pathname !== callbackPath) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not found');
        return;
      }

      const errorParam = requestUrl.searchParams.get('error');
      if (errorParam) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          `<h1>Authorization Cancelled</h1><p>Google returned error: ${escapeHtml(errorParam)}. You may close this tab.</p>`
        );
        fail(server, new Error(`OAuth authorization denied: ${errorParam}`));
        return;
      }

      const returnedState = requestUrl.searchParams.get('state');
      const code = requestUrl.searchParams.get('code');

      if (!code || returnedState !== state || !oauth2Client) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<h1>Invalid OAuth Callback</h1><p>State mismatch or missing authorization code.</p>');
        fail(server, new Error('Invalid OAuth callback (missing code or state mismatch).'));
        return;
      }

      try {
        const { tokens } = await oauth2Client.getToken(code);
        oauth2Client.setCredentials(tokens);

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          '<h1>Gmail Cleanup Authorized</h1><p>Authentication succeeded. You can close this tab and return to your terminal.</p>'
        );
        succeed(server, oauth2Client);
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<h1>Token Exchange Failed</h1><p>Check your terminal for details.</p>');
        fail(server, new Error(`Failed to exchange authorization code for tokens: ${(err as Error).message}`));
      }
    });

    server.on('error', (err) => {
      fail(server, new Error(`Local OAuth callback server error: ${err.message}`));
    });

    server.listen(fixedPort, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      const redirectUri = `http://127.0.0.1:${address.port}${callbackPath}`;
      oauth2Client = new OAuth2Client({ clientId, clientSecret, redirectUri });

      const authUrl = oauth2Client.generateAuthUrl({
        access_type: 'offline',
        prompt: 'consent',
        scope: SCOPES,
        state,
      });

      onAuthUrl(authUrl, redirectUri);

      tryOpenBrowser(authUrl);

      timer = setTimeout(() => {
        fail(server, new Error('Timed out waiting for OAuth authorization in the browser.'));
      }, AUTH_TIMEOUT_MS);
    });
  });
}

/**
 * Loads OAuth2 credentials, reuses cached token.json when valid, or runs
 * a local loopback OAuth2 authorization flow and caches the resulting token.
 */
export async function authorize(options: AuthorizeOptions = {}): Promise<OAuth2Client> {
  const credentialsPath = options.credentialsPath ?? DEFAULT_CREDENTIALS_PATH;
  const tokenPath = options.tokenPath ?? DEFAULT_TOKEN_PATH;
  const log = options.log ?? consoleLogger;
  const persistRefreshedTokens = (client: OAuth2Client) => {
    client.on('tokens', (newTokens) => {
      void saveToken(tokenPath, newTokens).catch((err) => {
        log(`Warning: failed to persist refreshed token: ${(err as Error).message}`, 'warn');
      });
    });
  };

  const { clientId, clientSecret, isWebClient, redirectUris } = await readCredentialsFile(credentialsPath);

  if (!options.reauth) {
    const savedTokens = await readSavedToken(tokenPath);
    if (savedTokens && hasRequiredScope(savedTokens)) {
      const oauth2Client = new OAuth2Client({ clientId, clientSecret });
      oauth2Client.setCredentials(savedTokens);
      persistRefreshedTokens(oauth2Client);
      return oauth2Client;
    }

    if (savedTokens && !hasRequiredScope(savedTokens)) {
      log('Cached token.json is missing required gmail.modify scope; re-authorizing...', 'info');
    }
  }

  const preferredRedirectUri = isWebClient ? redirectUris[0] : undefined;
  const oauth2Client = await runLoopbackOAuthFlow(
    clientId,
    clientSecret,
    options.onAuthUrl ?? printAuthUrl,
    preferredRedirectUri
  );

  await saveToken(tokenPath, oauth2Client.credentials);
  log(`Saved OAuth token to ${tokenPath}\n`, 'info');
  persistRefreshedTokens(oauth2Client);

  return oauth2Client;
}
