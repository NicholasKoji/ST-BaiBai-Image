import { computed, ref } from 'vue';
import { requestCompletion, requestViaMainApi, type ChatMsg } from '@/api/client';
import {
  profileInput,
  profileInstruction,
  profileOp,
  profilePins,
  readCompletion,
  type Completion,
} from '@/autoTag/englishProfile';
import { latestMvuFloor, mvuProfiles, readMvuSnapshot, selectedPortraits } from '@/autoTag/mvu';
import { parseObject } from '@/autoTag/protocol';
import {
  ARCHIVE_KEY,
  archiveForEntry,
  buildArchive,
  previousArchive,
  type MvuArchive,
} from '@/autoTag/mvuArchive';
import { getContext, type STContext } from '@/st/context';
import {
  BBI_CHAR_EXTRA_KEY,
  charTagLib,
  lockedCharTagNames,
  makeCharTagFloorDelta,
  profileGaps,
  readCharTagFloorDelta,
  recomputeCharTags,
  type CharTagEntry,
} from './charTags';
import { followsMvu, portraitSession, readPortraitSettings } from './portraitSettings';
import { getTagGenChannel } from './settings';

function resolve(ctx: STContext | null) {
  const config = readPortraitSettings(ctx);
  const floor = ctx && followsMvu(config) ? latestMvuFloor(ctx) : -1;
  const message = ctx?.chat[floor];
  const snapshot = ctx && message ? readMvuSnapshot(ctx, floor) : null;
  const profiles = mvuProfiles(snapshot, config);
  const people = selectedPortraits(profiles);
  const archive = buildArchive(
    people,
    config,
    lockedCharTagNames(),
    message?.swipe_id ?? 0,
    ctx ? previousArchive(ctx.chat, floor) : undefined,
  );
  return { floor, profiles, people, archive };
}

export const latestPortraits = computed(() => {
  void portraitSession.revision;
  void charTagLib.entries;
  return resolve(getContext());
});
export const syncing = ref(false);

export async function saveArchive(ctx: STContext, floor: number, archive: MvuArchive) {
  const message = ctx.chat[floor];
  if (!message || (message.swipe_id ?? 0) !== archive.swipe) throw new Error('当前回复已切换，未保存档案');
  const old = message.extra;
  const updated = { ...old, [ARCHIVE_KEY]: archive };
  message.extra = updated;
  try {
    await ctx.saveChat();
  } catch (e) {
    if (message.extra === updated) message.extra = old;
    throw e;
  }
  portraitSession.revision++;
}

// 本地只刷新 MVU 原料和分部位译词，不声称生成了新的角色档案。
export async function syncPortraits() {
  const ctx = getContext();
  if (!ctx || syncing.value || ctx.getCurrentChatId() !== portraitSession.chatId) return;
  const { floor, archive } = resolve(ctx);
  if (!ctx.chat[floor] || !archive.people.length) return;
  syncing.value = true;
  try {
    await saveArchive(ctx, floor, archive);
    toastr.success('已更新本楼 MVU 资料，英文档案不变。', '柏宝绘');
  } catch {
    toastr.error('本地同步失败', '柏宝绘');
  } finally {
    syncing.value = false;
  }
}

type Draft = Pick<CharTagEntry, 'name' | 'fields' | 'raw' | 'nl'>;

// 生成人物表单和保存分开，失败、取消、切换回复均不触碰正在使用的档案。
export async function generateProfile(draft: Draft) {
  const ctx = getContext();
  const chatId = ctx?.getCurrentChatId();
  if (!ctx || !chatId || chatId !== portraitSession.chatId) throw Error('请重新打开聊天');
  const name = draft.name.trim();
  const { floor, archive, people } = resolve(ctx);
  const message = ctx.chat[floor];
  const prior: CharTagEntry = {
    ...draft,
    name,
    fields: { ...draft.fields },
    history: [],
    source: 'ai',
    desc: '',
  };
  const person = archiveForEntry(archive, prior);
  if (!person || !message || lockedCharTagNames().has(name)) throw Error('未找到可用的 MVU 外貌资料');
  const pins = profilePins(readPortraitSettings(ctx), name);
  const input = profileInput(
    person,
    people.find((p) => p.name === person.name),
    prior,
    pins,
  );
  const original = charTagLib.entries.find((e) => e.name === name);
  const baseline = JSON.stringify(original);
  function current() {
    const live = getContext();
    if (
      !live ||
      live.getCurrentChatId() !== chatId ||
      live.chat[floor] !== message ||
      latestMvuFloor(live) !== floor ||
      (message.swipe_id ?? 0) !== archive.swipe ||
      lockedCharTagNames().has(name) ||
      JSON.stringify(charTagLib.entries.find((e) => e.name === name)) !== baseline
    )
      throw Error('聊天或档案已变化，请重新打开角色。');
    const state = resolve(live);
    const now = archiveForEntry(state.archive, prior);
    if (
      !now ||
      JSON.stringify(
        profileInput(
          now,
          state.people.find((p) => p.name === now.name),
          prior,
          profilePins(readPortraitSettings(live), name),
        ),
      ) !== JSON.stringify(input)
    )
      throw Error('勾选或 MVU 资料已变化，请重新生成。');
    return { live, state, now };
  }
  const channel = getTagGenChannel();
  const ask = async (messages: ChatMsg[]) => {
    const opts = { source: 'MVU 生成英文角色档案' };
    const raw = channel
      ? await requestCompletion(channel, messages, opts)
      : await requestViaMainApi(messages, opts);
    current();
    return parseObject(raw);
  };
  const messages: ChatMsg[] = [
    { role: 'system', content: profileInstruction },
    { role: 'user', content: JSON.stringify(input) },
  ];
  let completion: Completion | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    let result: Record<string, unknown>;
    try {
      result = await ask(messages);
    } catch (e) {
      if (attempt || !(e instanceof Error) || !/掉格式|空回复/.test(e.message)) throw e;
      messages.push({
        role: 'user',
        content: '上次输出无法解析。只返回严格的 JSON 对象，完整包含 fields、nl 和 parts。',
      });
      continue;
    }
    completion = readCompletion(result, person, prior, pins, completion);
    if (!completion.missing.length) break;
    messages.push(
      { role: 'assistant', content: JSON.stringify(result) },
      {
        role: 'user',
        content:
          '只补齐或修复以下缺失或无效的键，维持同一角色，仍使用原 JSON 层次和英文值。' +
          completion.missing.join(', '),
      },
    );
  }
  if (!completion || completion.missing.length)
    throw Error('英文档案未补齐，保留原档案。缺少 ' + (completion?.missing.join('、') || '有效返回'));
  const done = completion;
  return {
    fields: done.fields,
    nl: done.nl,
    parts: done.parts,
    async save(edited: Draft) {
      const { live, state, now } = current();
      if (
        edited.name.trim() !== name ||
        profileGaps(edited.fields).length ||
        /[^\x20-\x7e]/.test(edited.nl) ||
        !edited.nl.trim()
      ) {
        throw Error('请保留角色原名，补齐英文固定字段与外貌描述。');
      }
      now.parts = done.parts.map((p) => ({ ...p }));
      // 追加到当前回复的原生角色库变更，保留历史楼层和另一条回复。
      const existing = readCharTagFloorDelta(message);
      const ops = existing?.swipe === archive.swipe ? existing.ops : [];
      const previous = message.extra;
      const updated = {
        ...previous,
        [ARCHIVE_KEY]: state.archive,
        [BBI_CHAR_EXTRA_KEY]: makeCharTagFloorDelta(
          [...ops, profileOp(name, edited.fields, edited.nl)],
          archive.swipe,
        ),
      };
      message.extra = updated;
      try {
        await live.saveChat();
      } catch (e) {
        if (message.extra === updated) message.extra = previous;
        throw e;
      }
      recomputeCharTags();
      portraitSession.revision++;
    },
  };
}
