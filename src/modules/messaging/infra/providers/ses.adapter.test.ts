import { describe, it, expect, vi, afterEach } from 'vitest';
import { SesHttpEmailAdapter, isSesRegion } from './ses.adapter';

const config = { region: 'us-east-1', accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret' };
const sendInput = { from: 'shop@store.com', to: 'b@x.com', subject: 's', html: '<p>h</p>', text: 'h', headers: { 'List-Unsubscribe': '<x>' } };

describe('SesHttpEmailAdapter', () => {
  afterEach(() => vi.restoreAllMocks());

  it('POSTs a SigV4-signed SESv2 request and maps the message id', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ MessageId: 'ses-1' }), { status: 200 }));
    const res = await new SesHttpEmailAdapter(config).send({ ...sendInput, fromName: 'Shop', replyTo: 'help@store.com' });
    expect(res.providerMessageId).toBe('ses-1');
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe('https://email.us-east-1.amazonaws.com/v2/email/outbound-emails');
    expect((init!.headers as Record<string, string>).Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-east-1\/ses\/aws4_request/);
    const body = JSON.parse(init!.body as string);
    expect(body.FromEmailAddress).toBe('Shop <shop@store.com>');
    expect(body.Destination.ToAddresses).toEqual(['b@x.com']);
    expect(body.ReplyToAddresses).toEqual(['help@store.com']);
    expect(body.Content.Simple.Subject).toEqual({ Data: 's', Charset: 'UTF-8' });
    expect(body.Content.Simple.Headers).toEqual([{ Name: 'List-Unsubscribe', Value: '<x>' }]);
  });

  it('encodes a non-ASCII sender name and quotes one with specials', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ MessageId: 'm' }), { status: 200 }));
    const adapter = new SesHttpEmailAdapter(config);
    await adapter.send({ ...sendInput, fromName: 'Café' });
    await adapter.send({ ...sendInput, fromName: 'Shop, Inc.' });
    const from = (i: number) => JSON.parse(fetchMock.mock.calls[i][1]!.body as string).FromEmailAddress;
    expect(from(0)).toBe('=?UTF-8?B?Q2Fmw6k=?= <shop@store.com>');
    expect(from(1)).toBe('"Shop, Inc." <shop@store.com>');
  });

  it('surfaces the AWS error message with the status attached', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ message: 'Email address is not verified. The following identities failed the check in region US-EAST-1: shop@store.com' }), { status: 400 }),
    );
    await expect(new SesHttpEmailAdapter(config).send(sendInput)).rejects.toMatchObject({
      httpStatus: 400,
      message: expect.stringContaining('Email address is not verified'),
    });
  });

  it('refuses a region that is not an AWS region name without making a request', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    await expect(new SesHttpEmailAdapter({ ...config, region: 'evil.example.com/x' }).send(sendInput)).rejects.toThrow('invalid region');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('isSesRegion', () => {
  it('accepts AWS region names only', () => {
    for (const r of ['us-east-1', 'eu-west-2', 'ap-southeast-1', 'us-gov-west-1']) expect(isSesRegion(r)).toBe(true);
    for (const r of ['', 'US-EAST-1', 'us-east', 'evil.com', 'us-east-1.evil.com']) expect(isSesRegion(r)).toBe(false);
  });
});
