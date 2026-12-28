<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { getContext } from '@/st/context';
import {
  ageOf,
  charTagLib,
  CHAR_TAG_FIELD_LABELS as labels,
  FIELD_GROUPS,
  lockedCharTagNames,
  type CharTagField,
} from '@/state/charTags';
import {
  followsMvu,
  portraitSession as session,
  savePortraitSettings,
  type PortraitMode,
  type PortraitSettings,
} from '@/state/portraitSettings';
import { latestMvuFloor, readMvuSnapshot, portraitsFrom } from '@/autoTag/mvu';
import { composePortrait } from '@/autoTag/portraits';

const modes = [
  { id: 'auto', label: '全自动', help: '沿用自动建档，按每张图的出场人物补齐年龄与固定外貌。' },
  { id: 'mvu', label: 'MVU 联动', help: '按目标楼层读取人物、年龄与外貌。缺少快照时沿用自动档案。' },
  {
    id: 'manual',
    label: '手动精调',
    help: '仅锁定你指定的字段，其余继续自动更新。退出精调后暂停使用锁定值。',
  },
] as const;
const cfg = computed(() => session.settings);
const linked = computed(() => followsMvu(cfg.value));
const refresh = ref(0);
const latest = computed(() => {
  void session.revision;
  void refresh.value;
  const ctx = getContext();
  const floor = linked.value && ctx ? latestMvuFloor(ctx) : -1;
  const data = ctx && floor >= 0 ? readMvuSnapshot(ctx, floor) : null;
  return { floor, people: portraitsFrom(data, cfg.value.outfit, cfg.value.state) };
});
const names = computed(() => [
  ...new Set([
    ...charTagLib.entries.map((p) => p.name),
    ...latest.value.people.map((p) => p.name),
    ...cfg.value.pins.map((p) => p.name),
  ]),
]);
const person = ref('');
const field = ref<CharTagField>('age');
const value = ref('');
const selected = computed(() => latest.value.people.find((p) => p.name === person.value));
const pins = computed(() => cfg.value.pins.find((p) => p.name === person.value)?.fields ?? {});
const entry = computed(() => charTagLib.entries.find((p) => p.name === person.value));
const locked = computed(() => {
  void session.revision;
  return !!entry.value && lockedCharTagNames().has(person.value);
});
const example = computed(() => {
  const row = selected.value?.fields[field.value] || entry.value?.fields[field.value];
  if (row) return row;
  if (field.value === 'age') return ageOf(entry.value?.nl) || '例如 32';
  return field.value === 'height' ? '例如 175 cm' : '英文外貌词，如 oval face';
});
const sample = computed(
  () =>
    composePortrait({ name: person.value, tag: '', nl: '' }, charTagLib.entries, {
      people: latest.value.people,
      config: cfg.value,
      locked: lockedCharTagNames(),
    }).tag,
);
watch(
  () => session.chatId,
  () => {
    person.value = '';
    value.value = '';
  },
  { flush: 'sync' },
);
watch(
  names,
  (list) => {
    if (!list.includes(person.value)) person.value = list[0] ?? '';
  },
  { immediate: true },
);
watch([person, field], () => {
  value.value = '';
});
function update(patch: Partial<PortraitSettings>) {
  const next = { ...cfg.value, ...patch };
  if (!savePortraitSettings(next, session.chatId)) toastr.warning('请先打开对应聊天', '柏宝绘');
}
function choose(mode: PortraitMode) {
  if (cfg.value.mode === mode) return;
  update({ mode, follow: linked.value });
}
function pin(key: CharTagField, raw: string) {
  const name = person.value,
    input = raw.trim();
  if (!name || (locked.value && input)) return;
  if (input && /[<>]/.test(input)) return toastr.warning('字段不能含尖括号');
  if (
    input &&
    /[\u3400-\u9fff]/.test(input) &&
    !['age', 'height', 'weight', 'apparentAge', 'sex'].includes(key)
  ) {
    return toastr.warning('请使用英文绘图词，确保锁定的内容能直接写入人物栏。');
  }
  if (input && key === 'age' && !ageOf(input)) return toastr.warning('请填写数字年龄');
  const fields = { ...pins.value };
  if (input) fields[key] = input;
  else delete fields[key];
  const next = cfg.value.pins.filter((p) => p.name !== name);
  if (Object.keys(fields).length) next.push({ name, fields });
  update({ pins: next });
  value.value = '';
}
</script>

<template>
  <section class="portrait">
    <div class="mode" role="group" aria-label="当前聊天的外貌来源">
      <button
        v-for="m in modes"
        :key="m.id"
        type="button"
        :aria-pressed="cfg.mode === m.id"
        :disabled="!session.chatId"
        @click="choose(m.id)"
      >
        {{ m.label }}
      </button>
    </div>
    <p class="bbi-field-hint">
      {{ session.chatId ? modes.find((m) => m.id === cfg.mode)?.help : '打开聊天后可切换外貌来源。' }}
    </p>
    <div v-if="cfg.mode !== 'auto'" class="options">
      <label v-if="cfg.mode === 'manual'"
        ><input type="checkbox" :checked="cfg.follow" @change="update({ follow: !cfg.follow })" />联动
        MVU</label
      >
      <template v-if="linked">
        <label
          ><input
            type="checkbox"
            :checked="cfg.outfit"
            @change="update({ outfit: !cfg.outfit })"
          />穿着与配饰</label
        >
        <label
          ><input
            type="checkbox"
            :checked="cfg.state"
            @change="update({ state: !cfg.state })"
          />当前状态</label
        >
      </template>
    </div>
    <template v-if="linked">
      <div class="summary">
        <strong>{{
          latest.people.length
            ? '第 ' + latest.floor + ' 楼 · 识别到 ' + latest.people.length + ' 人'
            : '未识别到人物，沿用自动档案'
        }}</strong>
        <button type="button" class="bbi-btn bbi-btn-sm" @click="refresh++">刷新</button>
      </div>
      <details v-for="p in latest.people" :key="p.name" class="row">
        <summary>
          {{ p.name }}
          <span>{{
            [p.fields.age && p.fields.age + ' 岁', p.fields.height].filter(Boolean).join(' · ')
          }}</span>
        </summary>
        <dl>
          <template v-for="(v, k) in p.fields" :key="k"
            ><dt>{{ labels[k] }}</dt>
            <dd>{{ v }}</dd></template
          >
          <template v-for="(v, k) in p.outfit" :key="k"
            ><dt>{{ k }}</dt>
            <dd>{{ v }}</dd></template
          >
          <template v-if="p.state"
            ><dt>当前状态</dt>
            <dd>{{ p.state }}</dd></template
          >
        </dl>
      </details>
      <p class="bbi-field-hint">展开查看识别结果。选中的资料会发给写词模型，仅读取，不改动变量。</p>
    </template>
    <template v-if="cfg.mode === 'manual'">
      <p v-if="!names.length" class="bbi-field-hint">先添加本聊天角色，或开启 MVU 联动。</p>
      <template v-else>
        <div class="pair">
          <select v-model="person" class="bbi-input" aria-label="精调人物">
            <option v-for="name in names" :key="name">{{ name }}</option>
          </select>
          <select v-model="field" class="bbi-input" aria-label="锁定属性">
            <optgroup v-for="g in FIELD_GROUPS" :key="g.name" :label="g.name">
              <option v-for="f in g.fields.filter((x) => x !== 'alias' && x !== 'role')" :key="f" :value="f">
                {{ labels[f] }}
              </option>
            </optgroup>
          </select>
        </div>
        <p v-if="locked" class="bbi-field-hint">全局档案受保护。请先复制为本聊天角色。</p>
        <form v-else class="pair edit" @submit.prevent="pin(field, value)">
          <input
            v-model="value"
            class="bbi-input"
            maxlength="180"
            :placeholder="pins[field] || example"
            :aria-label="labels[field]"
          />
          <button type="submit" class="bbi-btn bbi-btn-primary" :disabled="!value.trim()">锁定</button>
        </form>
        <div class="options">
          <button
            v-for="(v, k) in pins"
            :key="k"
            type="button"
            class="pin"
            :aria-label="'解除锁定 ' + labels[k]"
            @click="pin(k, '')"
          >
            {{ labels[k] }} · {{ v }} ×
          </button>
        </div>
        <p v-if="sample" class="sample"><strong>固定词预览</strong> {{ sample }}</p>
      </template>
    </template>
  </section>
</template>

<style scoped>
.portrait {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 9px;
  margin: 0 0 15px;
  color: var(--bbi-ink);
}
.portrait p {
  margin: 0;
}
.mode,
.pair {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
}
.mode {
  background: var(--bbi-surface-2);
  border: 1px solid var(--bbi-line);
  padding: 3px;
  border-radius: var(--bbi-radius-sm);
}
.mode button,
.pin {
  font: inherit;
  font-size: 13px;
  background: none;
  border: 0;
  border-radius: var(--bbi-radius-sm);
  color: var(--bbi-ink-soft);
  cursor: pointer;
  padding: 8px 3px;
}
.mode [aria-pressed='true'] {
  background: var(--bbi-surface);
  color: var(--bbi-accent);
  font-weight: 700;
  box-shadow: 0 1px 3px #0001;
}
.options,
.summary,
.options label {
  display: flex;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
  font-size: 13px;
}
.options label {
  gap: 5px;
  padding: 3px 0;
  cursor: pointer;
}
.options input {
  accent-color: var(--bbi-accent);
}
.summary {
  justify-content: space-between;
}
.row {
  border-bottom: 1px solid var(--bbi-line);
  font-size: 13px;
}
summary {
  cursor: pointer;
  padding: 5px 0 10px;
  font-weight: 600;
}
summary span {
  float: right;
  font-weight: 400;
  color: var(--bbi-ink-muted);
}
dl {
  display: grid;
  grid-template-columns: 6em minmax(0, 1fr);
  gap: 5px;
  margin: 0 0 12px;
}
dt {
  color: var(--bbi-ink-muted);
}
dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.pair {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.pair.edit {
  grid-template-columns: minmax(0, 1fr) auto;
}
.pair .bbi-input {
  min-width: 0;
  width: 100%;
}
.pin,
.sample {
  background: var(--bbi-surface-2);
  padding: 6px 10px;
  color: var(--bbi-ink-soft);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.pin {
  color: var(--bbi-accent);
}
</style>
