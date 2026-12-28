import dgram from 'node:dgram';
import { describe, expect, it } from 'vitest';
import { UdpWakeSender } from '../../src/services/wake.js';

describe('Wake-on-LAN UDP delivery', () => {
  it('sends a real magic packet to a local UDP listener', async () => {
    const receiver = dgram.createSocket('udp4');
    try {
      await new Promise<void>((resolve) => receiver.bind(0, '127.0.0.1', resolve));
      const port = receiver.address().port;
      const received = new Promise<Buffer>((resolve) => receiver.once('message', resolve));
      await new UdpWakeSender([port]).send('08:BF:B8:12:34:56', ['127.0.0.1']);
      const packet = await received;
      expect(packet.length).toBe(102);
      expect([...packet.subarray(0, 6)]).toEqual([255, 255, 255, 255, 255, 255]);
      expect([...packet.subarray(6, 12)]).toEqual([8, 191, 184, 18, 52, 86]);
    } finally {
      receiver.close();
    }
  });

  it('fails instead of reporting success when no packets can be sent', async () => {
    await expect(new UdpWakeSender([]).send('08:BF:B8:12:34:56', ['127.0.0.1'])).rejects.toThrow(
      'could not be sent',
    );
  });
});
