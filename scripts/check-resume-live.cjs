// Одноразовый профиль, состояние на диске в момент остановки между двумя записями.
const assert = require('node:assert/strict')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } = require('node:fs')
const { join, resolve, parse } = require('node:path')
const electron = require('electron')
const { app, BrowserWindow } = electron

const root = resolve(__dirname, '..')
const profile = mkdtempSync(join(app.getPath('temp'), 'deepe-resume-'))
const work = join(profile, 'work')

const MOCK_PORT = 8853
const journal = join(profile, 'mock.jsonl')
app.setAppPath(root)
app.setPath('userData', profile)
mkdirSync(work, { recursive: true })

writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  version: 5,
  values: {
    'plugins.catalogUrl': '', 'presence.startAsleep': false, 'system.autostart': false, 'system.autoUpdate': false,
    'hotkeys.toggle': '', 'hotkeys.pilot': '', 'hotkeys.screenshot': '', 'hotkeys.panic': '',
    'walk.wander': false, 'walk.enabled': false, 'character.reactToMessages': false,
    'ui.clickOpens': 'popup', 'model.baseUrl': `http://127.0.0.1:${MOCK_PORT}`,
    'agent.confirmations': 'never', 'agent.allowedDirs': work, 'agent.runCode': 'sandbox'
  }
}))
writeFileSync(join(profile, 'state.json'), JSON.stringify({ keyGreeted: true, onboarded: true }))
writeFileSync(join(profile, 'secrets.json'), JSON.stringify({ apiKey: 'plain:' + Buffer.from('local-test').toString('base64') }))
process.env.PORT = String(MOCK_PORT)
process.env.MOCK_LOG = journal
process.env.MOCK_LOG_FULL = '1'
process.env.MOCK_TOOL_SLICE = '4000'
require('./mock-deepseek.js')
const chat = join(profile,'chat')
const sessionId = 'resume123', userAt = Date.now()-5000
const target = join(work,'output.txt')
const plan = [{path:target,content:'first',append:true},{path:target,content:'-second',append:true}]
const call = {id:'old_step',type:'function',function:{name:'write_file',arguments:JSON.stringify(plan[0])}}
const history = [
  {role:'user',ts:userAt,content:'цепочка write_file '+JSON.stringify(plan)},
  {role:'assistant',ts:userAt+1,content:'',tool_calls:[call],reasoning:'',out:null},
  {role:'tool',ts:userAt+2,content:'Записано в '+target,name:'write_file',tool_call_id:call.id}
]
mkdirSync(chat,{recursive:true})
const log = join(chat,sessionId+'.jsonl')
const mark = join(chat,'unfinished.json')
writeFileSync(target,'first')
writeFileSync(log,history.map(m=>JSON.stringify(m)).join('\n')+'\n')
writeFileSync(join(chat,'index.json'),JSON.stringify([{id:sessionId,title:'Тест',createdAt:userAt,updatedAt:userAt,count:3}]))
writeFileSync(mark,JSON.stringify({sessionId,userAt,step:1,attempts:0,outputs:[target]}))
require(join(root,'out/main/index.js'))
app.whenReady().then(async()=>{
  const until = Date.now()+40000
  while(existsSync(mark) && Date.now()<until) await new Promise(r=>setTimeout(r,80))
  assert.equal(existsSync(mark),false)
  assert.equal(readFileSync(target,'utf8'),'first-second')
  const rows=readFileSync(log,'utf8').trim().split('\n').map(l=>JSON.parse(l))
  assert.equal(rows.filter(r=>r.role==='tool').length,2)
  assert.equal(rows.at(-1).out?.[0]?.name,'output.txt')
  console.log('PASS: после перезапуска продолжен второй шаг без повтора первого')
  app.exit(0)
}).catch(e=>{console.error('FAIL',e);app.exit(1)})
