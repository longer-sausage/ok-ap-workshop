<script setup lang="ts">
import { computed, ref } from 'vue'
import { RefreshCw, Save } from 'lucide-vue-next'
import { api, ask, post, toast } from './api'
import { errorMessage } from './types'

const formats = {
  gemini: ['Gemini · generateContent', '/models/{模型}:generateContent'],
  openai: ['OpenAI · Chat Completions', '/chat/completions'],
  responses: ['OpenAI · Responses', '/responses'],
  claude: ['Claude · Messages', '/messages'],
}
type Format = keyof typeof formats
type Settings = {
  revision: number; provider: Format; base_url: string; model: string; prompt: string
  updated_at: string | null; has_key: boolean; service_enabled: boolean; encryption_ready: boolean
  defaults: Record<Format, string>; default_prompt: string
}
const path = '/admin/ai-settings'
const saved = ref<Settings>()
const form = ref<Settings>()
const key = ref('')
const clear = ref(false)
const busy = ref(false)
const issue = ref('')
const needsKey = computed(() => !saved.value?.has_key ||
  form.value?.base_url.trim().replace(/\/+$/, '') !== saved.value.base_url)
function reset(value: Settings) {
  saved.value = value
  form.value = { ...value }
  key.value = ''
  clear.value = false
}
async function load() {
  issue.value = ''
  try { reset(await api<Settings>(path)) }
  catch (e) { issue.value = errorMessage(e) }
}
function changeFormat(event: Event) {
  const data = form.value!
  const next = (event.target as HTMLSelectElement).value as Format
  if (!data.base_url || data.base_url === data.defaults[data.provider]) data.base_url = data.defaults[next]
  data.provider = next
  key.value = ''
}
async function save() {
  if (!form.value || busy.value) return
  if (clear.value && await ask({ title: '清除模型密钥', note: '自动审核会暂停领取任务。重新保存密钥后，等待中的投稿会继续审核。', action: '清除并保存', danger: true }) === null) return
  const { revision, provider, base_url, model, prompt } = form.value
  busy.value = true
  issue.value = ''
  try {
    reset(await post<Settings>(path, { revision, provider, base_url, model, prompt, api_key: clear.value ? '' : key.value.trim(), clear_key: clear.value }))
    toast(saved.value?.has_key ? '配置已生效，待审任务将使用新设置。' : '密钥已清除，自动审核已暂停。')
  } catch (e) { issue.value = errorMessage(e) }
  finally { busy.value = false }
}
load()
</script>

<template>
  <form v-if="form && saved" class="panel stack settings" @submit.prevent="save" autocomplete="off">
    <div class="split">
      <h2>AI 审核设置</h2>
      <small v-if="saved.updated_at">配置版本 {{ saved.revision }} · {{ new Date(saved.updated_at).toLocaleString('zh-CN') }}</small>
    </div>
    <p>保存后立即生效，无需重启容器。正在审核的投稿会重新排队，已完成的审核保持原结果。</p>
    <p class="alert" v-if="!saved.service_enabled || !saved.encryption_ready">请先在 Worker 配置审核服务凭据和加密密钥。</p>
    <p class="alert" v-else-if="!saved.has_key">尚未设置 API 密钥，自动审核已暂停。</p>
    <fieldset :disabled="busy" class="stack">
      <div class="pair">
        <label>接口格式
          <select :value="form.provider" @change="changeFormat">
            <option v-for="(info, name) in formats" :key="name" :value="name">{{ info[0] }}</option>
          </select>
        </label>
        <label>模型名称
          <input v-model="form.model" required maxlength="160" spellcheck="false" placeholder="填写服务商提供的模型 ID">
        </label>
      </div>
      <div class="stack compact">
        <label>API 基础地址
          <input type="url" v-model="form.base_url" required maxlength="500" spellcheck="false" :placeholder="form.defaults[form.provider]">
        </label>
        <div class="split">
          <small>工坊会自动追加 <code>{{ formats[form.provider][1] }}</code>。仅使用可信地址，投稿源码和密钥会发往此服务。</small>
          <button type="button" class="text" @click="form.base_url = form.defaults[form.provider]">使用官方地址</button>
        </div>
      </div>
      <div class="stack compact">
        <label>API 密钥
          <input type="password" v-model="key" autocomplete="new-password" maxlength="4096" :disabled="clear"
            :required="needsKey && !clear" :placeholder="clear ? '保存后清除密钥' : needsKey ? '请输入此地址对应的密钥' : '已加密保存，留空沿用原密钥'">
        </label>
        <div class="split">
          <small>{{ saved.has_key ? '已设置密钥。更换 API 地址时请重新输入。' : '密钥加密保存，保存后无法在页面查看。' }}</small>
          <label class="inline" v-if="saved.has_key"><input type="checkbox" v-model="clear" @change="key = ''">清除密钥并暂停</label>
        </div>
      </div>
      <div class="stack compact">
        <div class="split">
          <label for="review-prompt">审核提示词</label>
          <button type="button" class="text" @click="form.prompt = form.default_prompt">恢复默认提示词</button>
        </div>
        <textarea id="review-prompt" rows="9" maxlength="12000" required v-model="form.prompt" spellcheck="false"></textarea>
        <small>整包和静态检查通过后，模型会逐文件审核全部 Python 源码。各文件均为无、低或中风险时自动发布。作品未通过检查、模型判定高风险或无法确认安全性时，工坊会直接退回并向作者说明原因。审核服务异常时保留待审。</small>
      </div>
    </fieldset>
    <p v-if="issue" role="alert" class="error">{{ issue }}</p>
    <div class="actions">
      <button class="primary" :disabled="busy || !saved.encryption_ready"><Save />{{ busy ? '正在保存…' : '保存并生效' }}</button>
      <button type="button" :disabled="busy" @click="load"><RefreshCw />重新读取</button>
    </div>
  </form>
  <p v-else-if="issue" role="alert" class="error">{{ issue }} <button @click="load">重试</button></p>
  <p v-else class="loading">正在读取审核设置…</p>
</template>

<style scoped>
.settings { max-width: 900px; }
fieldset { min-width: 0; margin: 0; padding: 0; border: 0; }
.pair { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.inline input[type=checkbox] { flex: none; min-width: 0; }
textarea { line-height: 1.7; }
code { overflow-wrap: anywhere; }
@media (max-width: 650px) { .pair { grid-template-columns: 1fr; } }
</style>
