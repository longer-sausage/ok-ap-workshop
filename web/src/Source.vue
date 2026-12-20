<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { diffLines } from 'diff'
import { FileCode2, Folder, GitCompare, FileDown } from 'lucide-vue-next'
import { saveZip, versionFile } from './api'
import { imageFile, imageUrl, readArchive, type Files } from './archive'
import { code, errorMessage, size, type Version } from './types'

const props = defineProps<{ version: Version; versions: Version[]; review: boolean }>()
const emit = defineEmits<{ verified: [hash: string] }>()
const files = shallowRef<Files>()
const original = shallowRef<ArrayBuffer>()
const previous = shallowRef<Files>()
const compare = ref(0)
const current = ref('meta.py')
const page = ref(0)
const error = ref('')
const compareError = ref('')
const images = ref<{ url: string; title: string }[]>([])
const others = computed(() => props.versions.filter(item => item.id !== props.version.id))
const chunk = 128 * 1024
const limit = 512 * 1024
async function inspect(version: Version, signal: AbortSignal) {
  const bytes = await versionFile(version, signal)
  const { files } = await readArchive(bytes, signal)
  return { bytes, files }
}
watch(() => props.version, async (version, _, onCleanup) => {
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  emit('verified', '')
  files.value = undefined
  original.value = undefined
  previous.value = undefined
  current.value = 'meta.py'
  error.value = ''
  compare.value = props.review ? others.value.find(item => item.status === 'published' && item.id < version.id)?.id ?? 0 : 0
  try {
    const result = await inspect(version, controller.signal)
    if (controller.signal.aborted) return
    files.value = result.files
    original.value = result.bytes
    emit('verified', version.sha256)
  } catch (e) { if (!controller.signal.aborted) error.value = errorMessage(e) }
}, { immediate: true })
watch([compare, () => props.version], async ([id], _, onCleanup) => {
  previous.value = undefined
  compareError.value = ''
  const version = props.versions.find(v => v.id === id)
  if (!version) return
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  try { previous.value = (await inspect(version, controller.signal)).files }
  catch (e) { if (!controller.signal.aborted) compareError.value = errorMessage(e) }
}, { immediate: true })

const paths = computed(() => {
  const now = files.value ?? {}
  const before = previous.value ?? {}
  return [...new Set([...Object.keys(now), ...Object.keys(before)])].sort().map(path => {
    const a = now[path], b = before[path]
    const status = !previous.value ? '' : !a ? '删除' : !b ? '新增' :
      a.length !== b.length || !a.every((byte,i) => byte === b[i]) ? '修改' : ''
    const parts = path.split('/')
    return { path, status, name: parts.pop(), folder: parts.join('/') }
  })
})
const selected = computed(() => files.value?.[current.value])
const base = computed(() => previous.value?.[current.value])
const image = computed(() => imageFile(current.value))
const fingerprint = computed(() => /\.npz$/i.test(current.value))
const long = computed(() => Math.max(selected.value?.length ?? 0, base.value?.length ?? 0) > limit)
const showOld = ref(false)
const content = computed(() => (showOld.value ? base.value : selected.value) ?? base.value)
// Display directional controls explicitly so a reviewer sees the logical order.
const controls = /[\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu
const visible = (s: string) => s.replace(controls, c => '⟦U+' + c.charCodeAt(0).toString(16).toUpperCase().padStart(4,'0') + '⟧')
const decode = (bytes?: Uint8Array) => bytes ? new TextDecoder('utf-8',{ ignoreBOM:true }).decode(bytes) : ''
function segment(bytes: Uint8Array, index: number) {
  function boundary(offset: number) {
    while (offset > 0 && (bytes[offset] & 0xc0) === 0x80) offset--
    return offset
  }
  return bytes.subarray(boundary(index * chunk), boundary((index + 1) * chunk))
}
const changes = computed(() => {
  if (!previous.value || image.value || fingerprint.value || long.value) return null
  const diff = diffLines(decode(base.value), decode(selected.value), { timeout: 400, maxEditLength: 8000 })
  return diff?.map(part => {
    const prefix = part.added ? '+ ' : part.removed ? '− ' : '  '
    const lines = part.value.endsWith('\n') ? part.value.slice(0,-1) : part.value + ' ⟦末尾无换行⟧'
    return { ...part, value: visible(lines).split('\n').map(line => prefix + line).join('\n') + '\n' }
  }) ?? null
})
const text = computed(() => visible(decode(long.value && content.value ? segment(content.value, page.value) : content.value)))
watch([current, compare, showOld], () => { page.value = 0 })
watch([current,compare], () => { showOld.value = false })
watch([selected, base, image], (_, __, onCleanup) => {
  const urls: typeof images.value = []
  if (image.value && base.value) urls.push({ url: imageUrl(current.value, base.value), title:'对比版本' })
  if (image.value && selected.value) urls.push({ url: imageUrl(current.value, selected.value), title:'当前版本' })
  images.value = urls
  onCleanup(() => urls.forEach(item => URL.revokeObjectURL(item.url)))
}, { immediate: true })
</script>
<template>
  <section class="stack source">
    <div class="split">
      <h2>作品文件</h2>
      <div class="actions">
        <label class="inline" v-if="others.length"><GitCompare/>对比
          <select v-model.number="compare" aria-label="选择对比版本"><option :value="0">仅查看当前版本</option>
            <option v-for="v in others" :key="v.id" :value="v.id">v{{ v.version }}</option>
          </select>
        </label>
        <button v-if="original && review" @click="saveZip(original, code(version.work_id) + '-' + version.version + '.zip')"><FileDown/>保存审核包</button>
      </div>
    </div>
    <p class="hash">SHA-256 {{ version.sha256 }}</p>
    <p v-if="error || compareError" class="alert error">{{ error || compareError }}</p>
    <p v-if="!error && (!files || (compare && !previous && !compareError))" class="loading">正在校验并读取作品包…</p>
    <div class="source-browser" v-if="files">
      <nav class="files" aria-label="作品文件">
        <template v-for="(file,index) in paths" :key="file.path">
          <strong v-if="paths[index-1] && paths[index-1].folder !== file.folder || !index && file.folder"><Folder/>{{ visible(file.folder) || '根目录' }}</strong>
          <button :class="{ active: current === file.path }" :title="visible(file.path)" @click="current = file.path">
            <FileCode2/><span>{{ visible(file.name || '') }}</span><small v-if="file.status">{{ file.status }}</small>
          </button>
        </template>
      </nav>
      <section class="source-body">
        <div class="split file-heading"><code>{{ visible(current) }}</code><span v-if="content">{{ size(content.length) }}</span></div>
        <div v-if="image" class="image-review"><figure v-for="image in images" :key="image.url"><figcaption>{{ image.title }}</figcaption><img :src="image.url" :alt="image.title"></figure></div>
        <p v-else-if="fingerprint && content" class="muted">音效频谱模板（NPZ）</p>
        <pre v-else-if="changes" class="source-text"><span v-for="(part,i) in changes" :key="i" :class="{ added: part.added, removed: part.removed }">{{ part.value }}</span></pre>
        <template v-else-if="content">
          <div class="actions file-heading" v-if="previous && base && selected">
            <span>无法自动对比，正在显示{{ showOld ? '对比版本' : '当前版本' }}。</span><button @click="showOld = !showOld">{{ showOld ? '查看当前版本' : '查看对比版本' }}</button>
          </div>
          <pre class="source-text">{{ text }}</pre>
          <div class="pager" v-if="long && content.length > chunk">
            <button :disabled="!page" @click="page--">上一段</button><span>{{ page + 1 }} / {{ Math.ceil(content.length/chunk) }}</span><button :disabled="(page+1)*chunk >= content.length" @click="page++">下一段</button>
          </div>
        </template>
        <p v-else class="loading">请从文件列表选择文件。</p>
      </section>
    </div>
    <p class="muted" v-if="previous">绿色加号表示新增内容，红色减号表示从对比版本删除的内容。</p>
    <p class="muted" v-if="review">文本按 UTF-8 预览。方向控制符等不可见字符以 ⟦U+编号⟧ 标注，遇到乱码请核对原包。</p>
  </section>
</template>
