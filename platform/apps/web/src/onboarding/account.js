export const tools=[
 {id:'gmail',name:'Gmail',provider:'Google',example:'Draft a reply based on an email thread.'},
 {id:'googlecalendar',name:'Google Calendar',provider:'Google',example:'Find time for a meeting around your existing events.'},
 {id:'googledrive',name:'Google Drive',provider:'Google',example:'Bring a document into a project without copying its contents.'},
 {id:'slack',name:'Slack',provider:'Slack',example:'Turn a conversation in Slack into a task.'},
 {id:'github',name:'GitHub',provider:'GitHub',example:'Use an issue from a repository to start a task.'}
]
export const tidy=s=>String(s||'').trim().replace(/\s+/gu,' ')
export const first=s=>tidy(s).split(' ')[0]
export const initials=s=>{const a=tidy(s).split(' ');return (Array.from(a[0])[0]||'').toLocaleUpperCase()+(a.length>1?Array.from(a.at(-1))[0].toLocaleUpperCase():'')}
export const chosen = state => tools.filter(t=>state.connections.includes(t.id))
