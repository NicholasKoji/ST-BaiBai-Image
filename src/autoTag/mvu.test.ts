import { afterEach, describe, expect, it, vi } from 'vitest';
import { latestMvuFloor, readMvuSnapshot, waitForSnapshot, portraitsFrom } from './mvu';
import type { STContext } from '@/st/context';

const fixture = () => ({
  角色: {
    苏晴雅: {
      外貌: { 头发: '棕色中长发', 面容: '柔和鹅蛋脸' },
      穿着: { 上装: '蓝色衬衫', 下装: '深色长裤' },
      想法: 'DO_NOT_SEND',
    },
  },
  金钱: 999,
  falseValue: false,
  zero: 0,
  empty: '',
});
const context = (): STContext =>
  ({
    chat: [{ mes: '苏晴雅走进房间。', name: 'Narrator', is_user: false, is_system: false, swipe_id: 0 }],
    getCurrentChatId: () => 'a',
  }) as STContext;
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('target-bound MVU snapshots', () => {
  it('reads the requested message and active swipe, not the latest or previous swipe', () => {
    const ctx = context();
    ctx.chat[0].variables = [{ stat_data: { outfit: 'old' } }, { stat_data: { outfit: 'new' } }];
    ctx.chat[0].swipe_id = 1;
    ctx.chat.push({ ...ctx.chat[0], variables: [{ stat_data: { outfit: 'future' } }], swipe_id: 0 });
    expect(readMvuSnapshot(ctx, 0)).toEqual({ outfit: 'new' });
  });
  it('supports the MVU read API and always passes a concrete target id', () => {
    const getMvuData = vi.fn(() => ({ stat_data: { outfit: 'blue' }, schema: 'not sent' }));
    vi.stubGlobal('Mvu', { getMvuData });
    expect(readMvuSnapshot(context(), 0)).toEqual({ outfit: 'blue' });
    expect(getMvuData).toHaveBeenCalledWith({ type: 'message', message_id: 0 });
  });
  it('supports TavernHelper read API and tolerates unavailable helper exceptions', () => {
    vi.stubGlobal('Mvu', {
      getMvuData() {
        throw Error('initializing');
      },
    });
    vi.stubGlobal('TavernHelper', { getVariables: () => ({ stat_data: { outfit: 'blue' } }) });
    expect(readMvuSnapshot(context(), 0)).toEqual({ outfit: 'blue' });
  });
  it('does not use the UI preview floor for generation', async () => {
    const ctx = context();
    ctx.chat[0].variables = [{ stat_data: fixture() }];
    ctx.chat.push({ ...ctx.chat[0], variables: [] });
    expect(latestMvuFloor(ctx)).toBe(0);
    expect(await waitForSnapshot(ctx, 1, new AbortController().signal, undefined, 0)).toBeNull();
  });
  it('waits for a new snapshot and cancels when the swipe changes', async () => {
    vi.useFakeTimers();
    const ctx = context(),
      old = fixture(),
      fresh = { player: { name: 'Liu', age: 40 } };
    ctx.chat[0].variables = [{ stat_data: old }];
    const request = waitForSnapshot(ctx, 0, new AbortController().signal, old);
    ctx.chat[0].variables = [{ stat_data: fresh }];
    await vi.advanceTimersByTimeAsync(150);
    expect(await request).toEqual(fresh);
    const pending = waitForSnapshot(ctx, 0, new AbortController().signal, fresh);
    const check = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    ctx.chat[0].swipe_id = 1;
    await vi.advanceTimersByTimeAsync(150);
    await check;
  });
  it('uses a visual allowlist and does not mutate the message', () => {
    const data = fixture();
    const [p] = portraitsFrom(data);
    expect(p.name).toBe('苏晴雅');
    expect(p.fields.features).toBe('柔和鹅蛋脸');
    expect(p.outfit.上装).toBe('蓝色衬衫');
    expect(JSON.stringify(p)).not.toContain('DO_NOT_SEND');
    expect(portraitsFrom(data, false)[0].outfit).toEqual({});
    p.fields.hair = 'changed';
    expect(data).toEqual(fixture());
  });
});
