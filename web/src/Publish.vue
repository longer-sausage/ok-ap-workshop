<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ArrowLeft, CloudUpload, Download, FileArchive, ImagePlus, Send } from 'lucide-vue-next'
import { api, ask, maxZip, saveZip, toast, user, versionFile } from './api'
import { imageUrl, packArchive, readArchive, type Archive, type Pack } from './archive'
import { code, errorMessage, kindLabel, type Manifest, type Version, type Work } from './types'

const id = Number(useRoute().params.id)
const router = useRouter()
const work = shallowRef<Work>()
const bundle = shallowRef<Archive>()
const cover = shallowRef<Pack['cover']>()
const zipCover = computed(() => {
  const files = bundle.value?.files
  if (!files) return
  const name = ['cover.png', 'cover.webp'].find(path => files[path])
  if (name) return { name, bytes: files[name].slice().buffer }
})
const preview = ref('')
const filename = ref('')
const issue = ref('')
const busy = ref('')
const stop = new AbortController()
const form = reactive({ name: '', version: '', description: '', changelog: '', tags: '', characters: '' })
const versionPattern = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/
function nextVersion(version: string) {
  const parts = version.split('.').map(Number)
  for (let i = 2; i >= 0; i--) {
    if (++parts[i] <= 999999) return parts.join('.')
    parts[i] = 0
  }
  return ''
}
watch(() => cover.value === undefined ? zipCover.value : cover.value, (image, _, cleanup) => {
  const url = image ? imageUrl(image.name, new Uint8Array(image.bytes)) : ''
  preview.value = url
  if (url) cleanup(() => URL.revokeObjectURL(url))
})
onBeforeUnmount(() => stop.abort())
async function open(bytes: ArrayBuffer, name: string, edit = false) {
  const parsed = await readArchive(bytes, stop.signal)
  const m = parsed.manifest
  if (work.value && work.value.type !== m.type) throw new Error('新版本必须与原作品类型一致。')
  const values = {
    name: m.name, description: m.description ?? '', tags: m.tags?.join('，') ?? '',
    version: edit ? nextVersion(m.version) : m.version, changelog: edit ? '' : m.changelog ?? '',
    characters: m.requires?.characters?.join('，') ?? '',
  }
  bundle.value = parsed
  // Keep the original artwork or the author's explicit choice across replacement ZIPs.
  if (edit) cover.value = m.route?.auto_cover === true ? undefined : zipCover.value
  else if (!work.value) cover.value = undefined
  filename.value = name
  Object.assign(form, values)
}
onMounted(async () => {
  document.title = (id ? '发布新版本' : '投稿') + ' · OK-AP 工坊'
  if (!id) return
  busy.value = '正在读取最近一次投稿…'
  try {
    const w = await api<Work & {versions:Version[]}>('/works/' + id + '?include=versions', { signal: stop.signal })
    if (w.author_id !== user.value?.id) throw new Error('只有作者可以编辑此作品。')
    work.value = w
    const current = w.versions.find(v => v.id === w.version_id)
    if (!current) throw new Error('无法读取原版本，请选择本地作品包。')
    await open(await versionFile(current, stop.signal), code(id) + ' · v' + current.version, true)
  } catch (e) { issue.value = errorMessage(e) }
  finally { busy.value = '' }
})
function fileFrom(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  return file
}
async function choose(file?: File) {
  if (!file || busy.value || (id && !work.value)) return
  issue.value = ''
  busy.value = '正在检查文件…'
  try {
    if (file.size > maxZip) throw new Error('作品包不能超过 32 MiB。')
    if (!bundle.value && work.value?.cover_url && !work.value.manifest.route?.auto_cover) {
      const result = await ask({ title: '无法读取原封面', note: '继续后将使用新作品包的封面，也可以重新选择图片。', action: '使用新作品包' })
      if (result === null) return
    }
    await open(await file.arrayBuffer(), file.name)
  } catch (e) { issue.value = errorMessage(e) }
  finally { busy.value = '' }
}
async function chooseCover(file?: File) {
  if (!file || busy.value) return
  issue.value = ''
  busy.value = '正在读取封面…'
  try {
    if (!['image/png','image/webp'].includes(file.type) || file.size > 2 * 1024 * 1024) throw new Error('请选择不超过 2 MiB 的 PNG 或 WebP。')
    const bitmap = await createImageBitmap(file)
    bitmap.close()
    cover.value = { name: file.type === 'image/png' ? 'cover.png' : 'cover.webp', bytes: await file.arrayBuffer() }
  } catch (e) { issue.value = errorMessage(e) }
  finally { busy.value = '' }
}
function list(text: string) { return [...new Set(text.split(/[,，]/).map(v => v.trim()).filter(Boolean))] }
function edited(original: Manifest): Manifest {
  const version = form.version.trim()
  const name = form.name.trim()
  if (!name || !versionPattern.test(version)) throw new Error('请填写名称和三段版本号，例如 1.0.0。')
  if (work.value && version.localeCompare(work.value.version, 'en', { numeric: true }) <= 0) throw new Error('版本号必须高于 ' + work.value.version + '。')
  const tags = list(form.tags)
  const characters = list(form.characters)
  if (tags.length > 12 || tags.some(v => [...v].length > 32)) throw new Error('最多填写 12 个标签，每个不超过 32 字。')
  if (characters.length > 3 || characters.some(c => !/^[A-Za-z_]\w*$/.test(c))) throw new Error('请填写最多三个角色类名，例如 Starborn。')
  return { ...original, name, version, tags, description: form.description.trim(), changelog: form.changelog.trim(),
    requires: { ...original.requires, characters } }
}
async function submit(local: boolean) {
  if (busy.value || !bundle.value) return
  issue.value = ''
  busy.value = '正在打包…'
  try {
    const manifest = edited(bundle.value.manifest)
    const bytes = await packArchive({ files: bundle.value.files, manifest, cover: cover.value })
    if (local) return saveZip(bytes, (id ? code(id) : manifest.type) + '-' + manifest.version + '.zip')
    busy.value = '正在提交审核…'
    const version = await api<Version>(id ? '/works/' + id + '/versions' : '/works', {
      method: 'POST', body: bytes, headers: { 'Content-Type': 'application/zip' },
    })
    toast(version.status === 'rejected' ? '此版本已退回，请查看原因并修改后再提交。' : '已提交审核，可以在「我的作品」查看进度。')
    await router.push('/w/' + version.work_id + '?v=' + version.id)
  } catch (e) { issue.value = errorMessage(e) }
  finally { busy.value = '' }
}
</script>
<template>
  <div class="editor stack">
    <RouterLink class="back" :to="id ? '/w/' + id : '/library/mine'"><ArrowLeft />{{ id ? '返回作品' : '我的作品' }}</RouterLink>
    <h1>{{ id ? '发布新版本' : '分享作品' }}</h1>
    <p v-if="work">正在编辑 {{ work.name }} · {{ code(id) }}。修改说明也需提交新版本，审核期间原发布版仍可用。</p>
    <section class="panel stack" v-if="!id || work">
      <label class="drop" :class="{ disabled: busy }" @dragover.prevent @drop.prevent="choose($event.dataTransfer?.files[0])">
        <input type="file" class="sr" accept=".zip,application/zip" :disabled="!!busy" @change="choose(fileFrom($event))" />
        <FileArchive v-if="bundle" /><CloudUpload v-else />
        <strong>{{ filename || '选择或拖入作品 ZIP' }}</strong>
        <span v-if="bundle">{{ kindLabel[bundle.manifest.type] }} · {{ Object.keys(bundle.files).length }} 个文件 · 点击替换作品包</span>
        <span v-else>支持从 OK-AP 导出的路线、巡游和战斗方案，最大 32 MiB</span>
      </label>
      <details>
        <summary>作品包需要哪些文件？</summary>
        <p>将 manifest.json（工坊信息）和 meta.py（调度器）放在 ZIP 根目录。单段路线需 V3 route.json 和根目录从 0001.jsonl 开始连续编号的路段；多子路线在 route.json 的 subroutes 中声明各子路线，并在 subroutes/&lt;id&gt;/ 下放置连续编号的 .jsonl 路段。巡游需提供单起点或含 subroutes 的 patrol.json。</p>
        <p>支持 Python、JSON、JSONL、Markdown、TXT、PNG、WebP 和 NPZ，最多 1,000 个文件，解压后不超过 96 MiB。请移除缓存、私人数据和无权分享的内容。</p>
        <p>最小 manifest.json 示例</p>
        <code class="example">{"schema_version":1,"api_version":1,"type":"combat","name":"我的战斗方案","version":"1.0.0"}</code>
        <p>路线的 type 请填 route。网页只更新工坊信息和封面，不修改 meta.py。</p>
      </details>
    </section>
    <form v-if="bundle" @submit.prevent="submit(false)" class="panel stack">
      <fieldset class="stack" :disabled="!!busy">
        <div class="pair"><label>作品名称<input required maxlength="80" v-model="form.name"></label>
          <label>版本号<input required v-model="form.version" placeholder="1.0.0"><small v-if="work">须高于 {{ work.version }}</small></label></div>
        <label>作品介绍<textarea v-model="form.description" rows="5" maxlength="4000" placeholder="介绍用途、使用条件和注意事项"></textarea></label>
        <label>标签<input v-model="form.tags" placeholder="用逗号分隔，最多 12 个"></label>
        <label>所需角色<input v-model="form.characters" placeholder="例如 Starborn，多个类名用逗号分隔"><small>最多三个角色类名。请与 meta.py 声明保持一致。</small></label>
        <label>更新说明<textarea rows="3" v-model="form.changelog" maxlength="2000"></textarea></label>
        <div class="stack">
          <img v-if="preview" class="coverPreview" :src="preview" alt="作品封面预览">
          <div class="row"><label class="button"><ImagePlus />{{ preview ? '更换' : '添加' }}封面<input class="sr" type="file" accept="image/png,image/webp" @change="chooseCover(fileFrom($event))"></label>
            <button v-if="preview" type="button" @click="cover = null">移除</button>
            <button v-if="zipCover && cover !== undefined && cover !== zipCover" type="button" @click="cover = undefined">使用包内封面</button>
            <small>建议 16∶9，PNG 或 WebP，最大 2 MiB</small></div>
        </div>
        <p class="hint">工坊逐版审核。启用自动审核时，工坊会将包内全部 Python 源码（包括注释和字符串）发送给配置的 AI 服务。请先移除密钥和个人信息。审核通过后可自动发布，所有人都可以查看源码并下载完整作品包。作品未通过检查会直接退回，你可以在「我的作品」查看原因，修改后用更高的版本号重投。</p>
        <div class="row"><button class="primary"><Send />提交审核</button><button type="button" @click="submit(true)"><Download />保存为 ZIP</button></div>
      </fieldset>
    </form>
    <p role="status" v-if="busy">{{ busy }}</p>
    <p role="alert" class="error" v-if="issue">{{ issue }}</p>
  </div>
</template>
