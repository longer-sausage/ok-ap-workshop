<script setup lang="ts">
import { ref, watch } from 'vue'
import { Compass, Route, Swords } from 'lucide-vue-next'
import { externalImage, type Kind } from './types'
import { publicCover } from './covers'
const props = defineProps<{ src?: string | null; type: Kind; published:boolean }>()
const failed = ref(false)
const root=ref<HTMLElement>()
const image=ref('')
watch([root,()=>props.src,()=>props.published],([element,src,published],_,cleanup)=>{
  failed.value=false
  image.value=''
  const url=externalImage(src)
  if(!element || !url)return
  const match=published && /^\/api\/v1\/versions\/(\d+)\/cover$/.exec(src || '')
  let active=true
  let local=''
  const observer=new IntersectionObserver(async entries=>{
    if(!active || !entries.some(entry=>entry.isIntersecting))return
    observer.disconnect()
    if(!match){image.value=url;return}
    try{
      const blob=await publicCover(Number(match[1]))
      if(active) image.value=local=URL.createObjectURL(blob)
    }catch{failed.value=true}
  })
  observer.observe(element)
  cleanup(()=>{active=false;observer.disconnect();if(local)URL.revokeObjectURL(local)})
},{immediate:true})
</script>
<template>
  <div ref="root" class="cover" :class="type">
    <img v-if="image && !failed" :src="image" alt="" @error="failed = true">
    <component v-else :is="type === 'route' ? Route : type === 'patrol' ? Compass : Swords" :stroke-width="1.25" aria-hidden="true" />
    <slot />
  </div>
</template>
