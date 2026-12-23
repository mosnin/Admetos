// Browsers can probe the first bytes of a track before requesting the rest.
// The soundtrack is fixed and small. Accept one byte range, never a multipart body.
export function mediaResponse(request, bytes, headers) {
  const length = bytes.byteLength
  const range = request.headers.get('Range')
  const known = {'Accept-Ranges':'bytes',...headers}
  const match = /^bytes=(\d*)-(\d*)$/.exec(range || '')
  const response = (body, status, extra) => new Response(request.method==='HEAD'?null:body,{
    status,headers:{...known, 'Content-Length':String(body?.byteLength || 0),...extra}
  })
  if (!match || (!match[1] && !match[2])) return response(bytes,200)
  const lo = match[1] ? Number(match[1]) : Math.max(0,length-Number(match[2]))
  const hi = match[1] && match[2] ? Math.min(Number(match[2]),length-1) : length-1
  if (lo>hi || lo>=length) return response(null,416,{'Content-Range':'bytes */'+length})
  return response(bytes.subarray(lo,hi+1),206,{'Content-Range':'bytes '+lo+'-'+hi+'/'+length})
}
