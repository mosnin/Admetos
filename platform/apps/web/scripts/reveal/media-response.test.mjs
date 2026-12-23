import test from 'node:test'
import assert from 'node:assert/strict'
import {mediaResponse} from './media-response.mjs'
const file=Uint8Array.of(3,5,7,9,11,13)
for(const [range,status,data] of [[null,200,file],['bytes=0-1',206,[3,5]],['bytes=3-',206,[9,11,13]],
  ['bytes=-2',206,[11,13]],['bytes=5-8',206,[13]],['bytes=6-8',416,[]],['bytes=4-0',416,[]]]){
 test('soundtrack '+range,async()=>{
  const make=method=>mediaResponse(new Request('https://example.org',{method,headers:range?{range}:{}}),file,{'Content-Type':'audio/mp4'})
  const res=make('GET')
  assert.equal(res.status,status)
  assert.equal(res.headers.get('Content-Type'),'audio/mp4')
  assert.deepEqual(Array.from(new Uint8Array(await res.arrayBuffer())),Array.from(data))
  assert.equal(Number(make('HEAD').headers.get('Content-Length')),data.length)
  assert.equal(make('HEAD').body,null)
 })
}
