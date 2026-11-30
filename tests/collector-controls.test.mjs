import test from 'node:test';
import assert from 'node:assert/strict';
import { collectorControls } from '../plugin/ui/collector-controls.js';
const snapshot={accounts:[{enabled:true}],has_index:true,job:{state:'complete'}};
test('completed and interrupted tasks can start despite cached login markers',()=>{
  for(const job of ['complete','paused','failed','cancelled'])for(const session of ['unknown','verification','ready']){
    const c=collectorControls({...snapshot,job:{state:job},session:{state:session}});
    assert.equal(c.collectDisabled,false);assert.equal(c.newTaskDisabled,false);assert.equal(c.exportDisabled,false);
  }
});
test('loading, running, cancelling and submitting prevent overlapping tasks',()=>{
  for(const c of [collectorControls(null),collectorControls(snapshot,true),...['running','cancelling'].map(state=>collectorControls({...snapshot,job:{state}}))]){
    assert.equal(c.collectDisabled,true);assert.equal(c.newTaskDisabled,true);assert.equal(c.exportDisabled,true);
  }
});
test('account and index requirements do not prevent clearing old progress',()=>{
  const empty=collectorControls({...snapshot,accounts:[]});
  assert.equal(empty.collectDisabled,true);assert.equal(empty.newTaskDisabled,false);assert.match(empty.hint,/公众号/);
  assert.equal(collectorControls({...snapshot,accounts:[{enabled:false}]}).collectDisabled,true);
  const noIndex=collectorControls({...snapshot,has_index:false});
  assert.equal(noIndex.collectDisabled,false);assert.equal(noIndex.exportDisabled,true);
});
