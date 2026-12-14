<script setup lang="ts">
import { ref, watch } from 'vue'
import { Flag, Trash2 } from 'lucide-vue-next'
import { api, ask, loginLink, post, showError, toast, user } from './api'
import { date, errorMessage, type Comment, type Page } from './types'
import Pager from './Pager.vue'

const props = defineProps<{ id: number }>()
const path = '/works/' + props.id
const comments = ref<Page<Comment>>()
const error = ref('')
const draft = ref('')
const busy = ref(false)
let request = 0
async function load(page = 1) {
  const ticket = ++request
  error.value = ''
  try {
    const result = await api<Page<Comment>>(path + '/comments?page=' + page)
    if (ticket === request) comments.value = result
  } catch (e) { if (ticket === request) error.value = errorMessage(e) }
}
watch(() => props.id, () => load(), { immediate: true })
async function send() {
  if (!draft.value.trim() || busy.value) return
  busy.value = true
  try {
    await post(path + '/comments', { body: draft.value.trim() })
    draft.value = ''
    await load()
  } catch (e) { showError(e) }
  finally { busy.value = false }
}
async function remove(id: number) {
  if (await ask({ title: '删除评论', note: '这条评论将从作品讨论中删除。', action: '删除', danger: true }) === null) return
  try {
    await api('/comments/' + id, { method: 'DELETE' })
    await load(comments.value?.page)
  } catch (e) { showError(e) }
}
async function report(id: number) {
  const reason = await ask({ title: '举报评论', note: '管理员会查看这条评论。', reason: '举报原因', action: '提交举报' })
  if (!reason) return
  try { await post(path + '/report', { comment_id: id, reason }); toast('已提交举报') }
  catch (e) { showError(e) }
}
</script>
<template>
  <section class="stack">
    <h2>作品讨论<span class="muted" v-if="comments"> · {{ comments.total }}</span></h2>
    <form v-if="user" class="stack compact" @submit.prevent="send">
      <textarea aria-label="发表评论" v-model="draft" rows="3" maxlength="1000" placeholder="分享实测情况，或说明遇到的问题" required/>
      <div class="actions end"><button class="primary" :disabled="busy || !draft.trim()">发表评论</button></div>
    </form>
    <a v-else :href="loginLink('/w/' + id + '?tab=comments')">使用 GitHub 登录后参与讨论</a>
    <p v-if="error" class="alert error">{{ error }} <button class="text" @click="load()">重试</button></p>
    <template v-if="comments">
      <p v-if="!comments.total" class="muted">暂无评论</p>
      <article v-for="comment in comments.items" :key="comment.id" class="list-row stack compact">
        <div class="split">
          <div class="actions"><strong>{{ comment.author }}</strong><small v-if="user?.admin">用户 #{{ comment.author_id }} · 评论 #{{ comment.id }}</small><time>{{ date(comment.created_at) }}</time></div>
          <div class="actions" v-if="user">
            <button v-if="user.id !== comment.author_id" class="text subtle" @click="report(comment.id)"><Flag/>举报</button>
            <button v-if="user.admin || user.id === comment.author_id" class="text subtle" @click="remove(comment.id)"><Trash2/>删除</button>
          </div>
        </div>
        <p class="pre">{{ comment.body }}</p>
      </article>
      <Pager :page="comments.page" :total="comments.total" :limit="comments.limit" @change="load"/>
    </template>
  </section>
</template>
