import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {validateBlueprint} from '../plugin/blueprint-core.js';
const source=await readFile(new URL('../skills/xiumi-native-layout/scripts/opslion_native/contract.js',import.meta.url),'utf8');
const api=runInNewContext(source+'\nnativeContract()');
test('two staged occurrences keep the target local and cross-module links target a unique instance',()=>{
  const block=()=>({_comp:{_$uuid:'root',refCompId:'target',literal:'target'},children:[{_comp:{_$uuid:'target'}}]});
  const roots=[block(),block(),{_comp:{_$uuid:'unique'}},{_comp:{link:{href:'xiumish://action.opera/cubes/current/animation/play',targets:{unique:true}}}}];
  let n=0;api.rekey(roots,()=>String(++n));
  for(const root of roots.slice(0,2)){
    assert.equal(root._comp.refCompId,root.children[0]._comp._$uuid);
    assert.equal(root._comp.literal,'target');
  }
  assert.notEqual(roots[0]._comp.refCompId,roots[1]._comp.refCompId);
  assert.deepEqual(Object.keys(roots[3]._comp.link.targets),[roots[2]._comp._$uuid]);
});
test('unresolved or ambiguous operational links report a diagnostic and unrelated HTML remains unchanged',()=>{
  const roots=[{_comp:{_$uuid:'a'}},{_comp:{_$uuid:'a'}},{_comp:{refCompId:'a'}}];
  assert.throws(()=>api.rekey(roots,()=>Math.random().toString()),/歧义/);
  let n=0;const data=[{_comp:{_$uuid:'a',link:'xiumish://turn.opera/cubes/current/pages/uuid/a?x=1'},txt:{text:'a'}}];
  api.rekey(data,()=>String(++n));assert.equal(data[0]._comp.link,'xiumish://turn.opera/cubes/current/pages/uuid/1?x=1');
  assert.equal(data[0].txt.text,'a');
});
test('wire validation rejects a slot that points to another image before import',()=>{
  const bp={schema:'opslion-native-blueprint/v1',source:{paperId:'0'},pageStyle:{},modules:[{_comp:{},img:{type:'image',src:'https://example.org/a.png'}}],
    slots:[{id:'i:[0,"img","src"]',module:0,path:[0,'img'],kind:'image',field:'src',original:'https://example.org/b.png'}]};
  assert.throws(()=>validateBlueprint(bp),/原值/);
});

