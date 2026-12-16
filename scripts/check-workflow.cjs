const { test, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const ts = require('typescript')

const tsLoader = require.extensions['.ts']
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(readFileSync(file, 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file)
const JSZip = require('jszip')
const { selection } = require('../src/main/toolCatalog.ts')
const progress = require('../src/main/resume.ts')
const { patchOffice, officeText } = require('../src/main/office.ts')
const out = require('../src/main/deliverables.ts')
const {toolRisk} = require('../src/shared/risk.ts')
if (tsLoader) require.extensions['.ts'] = tsLoader
else delete require.extensions['.ts']

test('Группы загружаются до конца текущего хода', () => {
  const messages = [{role:'user',content:'привет'}]
  const visible = selection(messages)
  assert.ok(visible('load_tools') && visible('get_time'))
  for (const name of ['archive','mcp_example','convert','office_edit','app_control']) assert.ok(!visible(name))
  messages.push({role:'assistant',tool_calls:[{function:{name:'load_tools',arguments:'{"groups":["archive","mcp"]}'}}]})
  assert.ok(selection(messages)('archive') && selection(messages)('mcp_demo'))
  messages.push({role:'user',content:'изменить',files:[{name:'plan.xlsx'}]})
  assert.ok(selection(messages)('office_edit') && !selection(messages)('archive'))
})

test('Результаты после правки и переименования не дублируются',()=>{
  out.clearOutputs()
  for (const p of ['a.txt','a.txt','secret.key','.env','credentials.json','thumb.tmp']) out.produced(p)
  out.movedOutput('a.txt','b.txt')
  assert.deepEqual(out.outputPaths(),['b.txt'])
  out.clearOutputs()
  assert.deepEqual(out.outputPaths(),[])
})

test('Продолжение не повторяет завершённые шаги, останавливается после трёх сбоев',()=>{
  const dir=mkdtempSync(join(tmpdir(),'deepe-resume-'))
  try {
    const state={sessionId:'abc',step:1,userAt:123,attempts:0,outputs:[]}
    progress.saveProgress(dir,state)
    const calls=['done','unknown'].map(id=>({id,function:{name:'edit_file'}}))
    const h=[{role:'user',ts:123},{role:'assistant',tool_calls:calls},{role:'tool',tool_call_id:'done'}]
    assert.deepEqual(progress.resumePoint(progress.readProgress(dir),h).missing,[calls[1]])
    assert.equal(progress.resumePoint({...state,attempts:3},h),undefined)
    assert.equal(progress.resumePoint(state,[...h,{role:'user',ts:456}]),undefined)
    assert.equal(progress.resumePoint(state,[...h,{role:'assistant',content:'готово'}]),undefined)
    writeFileSync(join(dir,'unfinished.json'),'{')
    assert.equal(progress.readProgress(dir),undefined)
  } finally { rmSync(dir,{recursive:true,force:true}) }
})

test('XLSX сохраняет посторонние части, стили и формулы, добавляет ячейки по порядку',async()=>{
  const z=new JSZip()
  z.file('xl/workbook.xml','<workbook xmlns="urn:x" xmlns:r="urn:r"><sheets><sheet name="Лист" r:id="r1"/></sheets></workbook>')
  z.file('xl/_rels/workbook.xml.rels','<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>')
  const sheet='xl/worksheets/sheet1.xml'
  z.file(sheet,'<worksheet xmlns="urn:x"><dimension ref="A1:C1"/><sheetData><row r="1"><c r="A1" s="3"><v>4</v></c><c r="C1"><f>A1+2</f></c></row></sheetData></worksheet>')
  z.file('xl/media/image.png',Buffer.from([1,2,3]))
  const file=await z.generateAsync({type:'nodebuffer'})
  const result=await patchOffice(file,'.xlsx',[{sheet:'Лист',cell:'A1',value:7},{cell:'B1',formula:'=SUM(A1:A2)',styleFrom:'A1'},{cell:'A2',value:'=1 & 2'}])
  const view = await officeText(result,'.xlsx')
  assert.ok(view.includes('Лист «Лист»') && view.includes('B1 [стиль 3] =SUM(A1:A2)'))
  assert.ok(view.includes('A2 [стиль 0] "=1 & 2"'))
  const newZip=await JSZip.loadAsync(result)
  const s=await newZip.file(sheet).async('string')
  assert.match(s,/A1" s="3"><v>7.*B1" s="3"><f>SUM\(A1:A2\).*C1"><f>A1\+2/)
  assert.match(s,/inlineStr.*=1 &amp; 2/)
  assert.deepEqual(await newZip.file('xl/media/image.png').async('nodebuffer'),Buffer.from([1,2,3]))
  await assert.rejects(patchOffice(file,'.xlsx',[{cell:'XFE1',value:2}]))
  await assert.rejects(patchOffice(file,'.xlsx',[{cell:'A1',sheet:'Другой',value:3}]))
  assert.equal(toolRisk('office_edit',{path:join(tmpdir(),'f.xlsx')}).risky,true)
})

test('DOCX заменяет фрагмент на стыке двух участков, сохраняет форматирование и колонтитулы',async()=>{
  const z=new JSZip()
  const path='word/document.xml'
  z.file(path,'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>До ста</w:t></w:r><w:r><w:t>рое после</w:t></w:r></w:p></w:body></w:document>')
  z.file('word/header1.xml','header')
  const file=await z.generateAsync({type:'nodebuffer'})
  const bytes=await patchOffice(file,'.docx',[{find:'старое',text:'новое & точное'}])
  assert.equal(await officeText(bytes,'.docx'),'¶1 До новое & точное после')
  const result=await JSZip.loadAsync(bytes)
  assert.match(await result.file(path).async('string'),/w:b.*До новое &amp; точное.* после/)
  assert.equal(await result.file('word/header1.xml').async('string'),'header')
  await assert.rejects(patchOffice(file,'.docx',[{paragraph:1,text:'изменено'},{find:'нет такого',text:'x'}]))
})
