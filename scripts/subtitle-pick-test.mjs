/**
 * Which subtitle track the social connector reads (pickSubtitleTrack / guessLanguage, 2026-11-29).
 * Bug it pins: with no language asked for, the first track was taken, and the API lists tracks alphabetically —
 * an English NASA video came back as "Arabic (auto-generated)". No network.
 *
 *   pnpm build && node scripts/subtitle-pick-test.mjs
 */
process.env.APIMODELS_MCP_NO_MAIN = '1'
import { pickSubtitleTrack, guessLanguage, buildProfileServer } from '../dist/profiles.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

let bad = 0
const ok = (name, cond, detail = '') => { console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${name}${cond ? '' : '  <- ' + detail}`); if (!cond) bad++ }
const tr = (name, tag) => ({ language_name: name, language_tag: tag, urls: [{ format: 'json3', url: 'https://x/' + tag }] })
const show = (t) => (t ? `${t.language_name} (${t.language_tag})` : String(t))

// The real list for https://www.youtube.com/watch?v=TQUqnOtUC_M on 2026-11-29 (22 tracks, alphabetical).
const nasa = [
  ['Arabic', 'ar'], ['Bangla', 'bn'], ['Dutch', 'nl'], ['English', 'en', true], ['English', 'en'], ['French', 'fr'], ['German', 'de'],
  ['Hebrew', 'iw'], ['Hindi', 'hi'], ['Indonesian', 'id'], ['Italian', 'it'], ['Japanese', 'ja'], ['Korean', 'ko'], ['Malayalam', 'ml'],
  ['Polish', 'pl'], ['Portuguese', 'pt'], ['Punjabi', 'pa'], ['Russian', 'ru'], ['Spanish', 'es'], ['Tamil', 'ta'], ['Telugu', 'te'], ['Ukrainian', 'uk'],
].map(([n, t, uploaded]) => tr(uploaded ? n : `${n} (auto-generated)`, t))
const nasaMeta = { title: '2026 Thanksgiving Message from the International Space Station', description: 'NASA astronauts share reflections, well wishes, and meal plans for Thanksgiving while living and working aboard the station.' }

console.log('\n— the video that showed the bug —')
let p = pickSubtitleTrack(nasa, nasaMeta)
ok('no language asked → the uploaded English track, not "Arabic (auto-generated)"', p?.language_name === 'English' && p?.language_tag === 'en', show(p))
p = pickSubtitleTrack(nasa, { ...nasaMeta, language: 'ja' })
ok('asked for ja → Japanese', p?.language_tag === 'ja', show(p))
p = pickSubtitleTrack(nasa, { ...nasaMeta, language: 'en' })
ok('asked for en → the uploaded English track before the automatic one', p?.language_name === 'English', show(p))
p = pickSubtitleTrack(nasa, { ...nasaMeta, language: 'he' })
ok('asked for he → the track YouTube tags iw', p?.language_tag === 'iw', show(p))
p = pickSubtitleTrack(nasa, { ...nasaMeta, language: 'xx' })
ok('asked for a language that is not there → falls back to the uploaded English track', p?.language_name === 'English', show(p))

console.log('\n— only automatic tracks: pick the one in the video\'s own language —')
const autoOnly = nasa.filter((t) => /auto-generated/.test(t.language_name))
p = pickSubtitleTrack(autoOnly, nasaMeta)
ok('English title → English (auto-generated)', p?.language_tag === 'en', show(p))
p = pickSubtitleTrack(autoOnly, { title: 'Cómo preparar la mejor paella de la casa', description: 'Una receta para toda la familia con los ingredientes de siempre.' })
ok('Spanish title → Spanish (auto-generated)', p?.language_tag === 'es', show(p))
p = pickSubtitleTrack(autoOnly, { title: '如何在家做一碗好吃的拉面', description: '' })
ok('Chinese title, no Chinese track → English, not Arabic', p?.language_tag === 'en', show(p))
p = pickSubtitleTrack([...autoOnly, tr('Chinese (auto-generated)', 'zh-Hans')], { title: '如何在家做一碗好吃的拉面' })
ok('Chinese title with a zh-Hans track → that track', p?.language_tag === 'zh-Hans', show(p))
p = pickSubtitleTrack(autoOnly, { title: 'Как приготовить борщ дома', description: '' })
ok('Russian title → Russian', p?.language_tag === 'ru', show(p))
p = pickSubtitleTrack(autoOnly, { title: '東京で一番おいしいラーメンを食べてみた', description: '' })
ok('Japanese title (kanji + kana) → Japanese, not Chinese', p?.language_tag === 'ja', show(p))
p = pickSubtitleTrack(autoOnly, { title: '12345', description: '' })
ok('no clue in the title → English automatic track', p?.language_tag === 'en', show(p))
p = pickSubtitleTrack([tr('Arabic (auto-generated)', 'ar'), tr('French (auto-generated)', 'fr')], { title: '' })
ok('no clue and no English → the first track', p?.language_tag === 'ar', show(p))

console.log('\n— uploaded tracks —')
p = pickSubtitleTrack([tr('Arabic', 'ar'), tr('English (auto-generated)', 'en'), tr('Spanish', 'es')], { title: 'Receta de tortilla de patatas con cebolla', description: 'La receta de la abuela para toda la familia' })
ok('several uploaded → the one in the title\'s language', p?.language_tag === 'es', show(p))
p = pickSubtitleTrack([tr('Arabic', 'ar'), tr('English', 'en')], { title: '' })
ok('several uploaded, no clue → English', p?.language_tag === 'en', show(p))
p = pickSubtitleTrack([tr('中文（中国）', 'zh-CN'), tr('English (auto-generated)', 'en')], { title: 'B站视频' })
ok('Bilibili-style uploaded zh-CN track is used', p?.language_tag === 'zh-CN', show(p))
ok('empty list → undefined', pickSubtitleTrack([], {}) === undefined)

console.log('\n— guessLanguage —')
for (const [text, want] of [
  ['2026 Thanksgiving Message from the International Space Station', 'en'], ['Les meilleures recettes de la semaine pour toute la famille', 'fr'],
  ['Die besten Tipps für den Garten und das Haus', 'de'], ['Como fazer o melhor pão de queijo em casa', 'pt'], ['한국 여행 브이로그', 'ko'],
  ['مرحبا بكم في القناة', 'ar'], ['Hoe maak je de lekkerste pannenkoeken van het jaar', 'nl'], ['ok', null], ['', null],
]) {
  const g = guessLanguage(text)
  ok(`"${text.slice(0, 32)}" → ${want}`, g === want, String(g))
}

console.log('\n— the orderings that matter beyond the NASA case —')
p = pickSubtitleTrack([tr('Arabic', 'ar'), tr('English (auto-generated)', 'en')], { title: 'How to fix a flat tire in five minutes' })
ok('English video with an uploaded Arabic track and an automatic English one → English', p?.language_tag === 'en', show(p))
p = pickSubtitleTrack([tr('English (auto-generated)', 'en'), tr('English', 'en')], { language: 'en' })
ok('asked for en, automatic listed first → the uploaded one', p?.language_name === 'English', show(p))
p = pickSubtitleTrack([tr('English (auto-generated)', 'en'), tr('English', 'en')], { title: 'How to fix a flat tire in five minutes' })
ok('English title, automatic listed first → the uploaded English one', p?.language_name === 'English', show(p))
p = pickSubtitleTrack([tr('Chinese (auto-generated)', 'zh'), tr('Japanese (auto-generated)', 'ja')], { title: '東京都内最新人気拉麺店完全攻略のまとめ' })
ok('more kanji than kana in the title → still Japanese', p?.language_tag === 'ja', show(p))

p = pickSubtitleTrack([tr('Arabic (auto-generated)', 'ar'), tr('French', 'fr')], { title: '2026' })
ok('no clue, no English → the uploaded track before an automatic one', p?.language_tag === 'fr', show(p))

console.log('\n— through the tools (transcribe_post and get_subtitles read the picked track) —')
const fetched = []
globalThis.fetch = async (u) => { fetched.push(String(u)); return new Response(JSON.stringify({ events: [{ segs: [{ utf8: 'TEXT FROM ' + String(u).split('/').pop() }] }] }), { status: 200 }) }
const calls = []
const helpers = {
  version: 'test', waitCap: () => 30, profile: 'social',
  apiFetch: async (path) => {
    calls.push(path)
    if (path === '/media/extract') return { data: { site: 'youtube', title: nasaMeta.title, text: nasaMeta.description, author: 'NASA', medias: [{ type: 'video' }] } }
    if (path === '/media/subtitles') return { data: { site: 'youtube', title: nasaMeta.title, text: nasaMeta.description, subtitles: nasa } }
    throw new Error('unexpected ' + path)
  },
  submitAndWait: async () => { throw new Error('should not transcribe') }, pollTask: async () => { throw new Error('no') },
  transcriptText: () => '', imagePreview: async () => null, uploadLink: () => ({ url: '', ttlMinutes: 15 }),
}
const [ct, st] = InMemoryTransport.createLinkedPair()
await buildProfileServer('social', helpers).connect(st)
const client = new Client({ name: 'subtitle-test', version: '1' })
await client.connect(ct)
const textOf = (r) => (r.content || []).map((c) => c.text || '').join('\n')
let r = await client.callTool({ name: 'transcribe_post', arguments: { url: 'https://www.youtube.com/watch?v=TQUqnOtUC_M' } })
ok('transcribe_post reads the English track', /TEXT FROM en/.test(textOf(r)) && fetched.at(-1) === 'https://x/en' && !/Arabic/.test(textOf(r)), textOf(r).slice(0, 300))
ok('transcribe_post says which language it used', /published subtitles \(English\)/.test(textOf(r)), textOf(r).slice(0, 300))
r = await client.callTool({ name: 'get_subtitles', arguments: { url: 'https://www.youtube.com/watch?v=TQUqnOtUC_M' } })
ok('get_subtitles with no language → English', fetched.at(-1) === 'https://x/en' && /shown: English/.test(textOf(r)), textOf(r).slice(0, 300))
r = await client.callTool({ name: 'get_subtitles', arguments: { url: 'https://www.youtube.com/watch?v=TQUqnOtUC_M', language: 'de' } })
ok('get_subtitles with language de → German', fetched.at(-1) === 'https://x/de', fetched.at(-1))

console.log(bad ? `\n${bad} FAILED` : '\nall passed')
process.exit(bad ? 1 : 0)
