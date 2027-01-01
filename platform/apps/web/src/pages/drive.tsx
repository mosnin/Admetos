import { Prose } from '@apollo/src/components/docs/Section'
import { InlineLink, Text, ListGroup, Carousel_001 } from '@orbit/core'
import { Avatar as Thumbnail } from '@orbit/core/screens/avatar-clean'
import { IconButton } from '@orbit/core/screens/icon-button-clean'
import { Button as Control } from '@orbit/core/screens/button-clean'
import { TextField } from '@orbit/core/screens/text-field-clean'
// Screen: a person keeps their files in Admetos and finds the ones their agents made. Primary: upload.
// One folder at a time (breadcrumbs above, folders first), the whole Drive by search, and the trash. Each file
// opens a sheet (deep linked by ?item=<urn>) with its versions, who it is shared with, who else has it open and
// its discussion (the file's collab room, ADR 0073); the row menu renames,
// moves, shares and trashes. Files dropped on the page upload into the folder being shown. A name is edited in
// place (F2 or the row menu), Delete trashes the focused row with an undo, a row dragged onto a folder moves into
// it, and a new folder is made at once with its name ready to type.
import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { fileAnchor } from '@admetos/collab/files'
import type { Subject } from '../client/collab'
import { ClientError } from '../client/port'
import type {
  DriveActivityRow,
  DriveCopyPlan,
  DriveFileDetail,
  DriveFolderView,
  DriveGranteeInput,
  DriveItem,
  DriveShareView,
  DriveSpaceChoice,
  Member,
  Team,
} from '../client/types'
import { BrandLogo } from '../components/brand-logo'
import { Discussion, PresenceStack } from '../components/collab'
import {
  Plus as Add,
  Bot,
  ChevronDown,
  ChevronLeft,
  Code,
  Copy,
  FileText as Document,
  Folder as DriveIcon,
  Folder,
  Gauge,
  type OrbitIcon as Icon,
  DotsThree as More,
  User as Person,
  Upload,
} from '@orbit/core/icons'
import {
  type Column,
  DataTable,
  Facts,
  FilterMenu,
  Menu,
  type MenuItem,
  PageHead,
  RowMenu,
  type RowProps,
  SearchField,
  Section,
  StatTile,
  TableFoot,
  TickMeter,
  useListing,
} from '../components/data'

import { Load } from '../components/load'
import {
  Avatar,
  Button,
  Empty,
  ERROR_COPY,
  Modal,
  Segmented,
} from '../components/ui'
import { useClient, useResource } from '../lib/data'
import { Orb } from '../components/agent'
import { appName, bytes, left, now, stamp } from '../lib/format'
import { uploadFile } from '../lib/upload'
import { useShell } from '../shell'
import { EmptyNote } from '../components/page'
import { Sheet } from '../components/sheet'

const KIND_ICON: Record<DriveItem['kind'], Icon> = {
  folder: Folder,
  document: Document,
  image: Document,
  data: Gauge,
  code: Code,
  other: Document,
}
const KIND_WORD: Record<DriveItem['kind'], string> = {
  folder: 'Folder',
  document: 'Document',
  image: 'Image',
  data: 'Data',
  code: 'Code',
  other: 'File',
}
const WEEK = 7 * 86_400_000
/** How long a passing status (a copy made, with its undo) stays. */
const STATUS_MS = 8000

export function groupByApp(items: DriveItem[]): [string, DriveItem[]][] {
  const out = new Map<string, DriveItem[]>()
  for (const d of [...items].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  ))
    out.set(d.app, [...(out.get(d.app) ?? []), d])
  return [...out]
}

const authorOf = (d: DriveItem) =>
  d.by.name ??
  (d.by.kind === 'agent'
    ? 'An agent'
    : d.by.kind === 'app'
      ? appName(d.app)
      : d.by.kind === 'link'
        ? 'Upload link'
        : 'A teammate')
/** A folder as one zip (ADR 0053 decision 21): a navigation, as a file's download is. */
const zipUrl = (id: string) =>
  `/api/drive/folders/${encodeURIComponent(id)}/zip`
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
/** A name a new folder can take here: "Untitled folder", or the first numbered one no item here has. */
export function freshFolderName(items: { name: string }[]): string {
  const taken = new Set(items.map((d) => d.name.toLowerCase()))
  for (let n = 1; ; n++) {
    const name = n === 1 ? 'Untitled folder' : `Untitled folder ${n}`
    if (!taken.has(name.toLowerCase())) return name
  }
}
/** A name Drive takes: something other than spaces, at most 255 characters, and no slash. */
export const validName = (name: string) =>
  name.trim().length > 0 && name.length <= 255 && !/[/\\]/.test(name)
/** How many sibling folders the row menu's "Move to" lists before handing over to the picker. */
const MOVE_TO_MAX = 6
/**
 * The folders files were last moved into, newest first, so "Move to" offers them first. Held for this visit only:
 * the browser keeps no workspace data.
 */
let recentFolders: string[] = []
const RECENT_MAX = 8
/** Folders in the order "Move to" offers them: the ones moved into most recently first, then the rest as listed. */
export function recentFirst<T extends { id: string }>(
  folders: T[],
  recent: string[],
): T[] {
  const rank = new Map(recent.map((id, i) => [id, i]))
  return [...folders].sort(
    (a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity),
  )
}
/** The recent list with `id` moved to the front. */
export const withRecent = (recent: string[], id: string): string[] =>
  [id, ...recent.filter((x) => x !== id)].slice(0, RECENT_MAX)
/** People whose name matches what was typed: names starting with it first, then any word starting with it, then any containing it. */
export function matchPeople<T extends { label: string }>(
  people: T[],
  q: string,
): T[] {
  const t = q.trim().toLowerCase()
  if (!t) return []
  const rank = (p: T) => {
    const n = p.label.toLowerCase()
    return n.startsWith(t)
      ? 0
      : n.split(/\s+/).some((w) => w.startsWith(t))
        ? 1
        : n.includes(t)
          ? 2
          : 3
  }
  return people
    .map((p) => [p, rank(p)] as const)
    .filter(([, r]) => r < 3)
    .sort((a, b) => a[1] - b[1])
    .map(([p]) => p)
}
/** What a dragged row carries, so only Drive's own rows (never a file from the desktop) drop onto a folder. */
const DRAG_TYPE = 'application/x-admetos-drive-item'
/** The row of a folder being named before it is made. */
const NEW_FOLDER = 'new-folder'
/** Put focus back on a row's name, once it is drawn (a new folder's row arrives with the next listing). */
function focusRow(id: string, frames = 60): void {
  requestAnimationFrame(() => {
    const el = document.querySelector<HTMLElement>(
      `[data-item="${CSS.escape(id)}"]`,
    )
    if (el) el.focus()
    else if (frames > 0) focusRow(id, frames - 1)
  })
}
const openUrl = (id: string, download = false) =>
  `/api/drive/files/${encodeURIComponent(id)}/open${download ? '?download=1' : ''}`
/** The version is named by when it changed, so a new version is never shown its old thumbnail. */
const thumbUrl = (d: DriveItem) =>
  `/api/drive/files/${encodeURIComponent(d.id)}/thumbnail?v=${encodeURIComponent(d.updatedAt)}`
const failed = (e: unknown, what: string) =>
  e instanceof ClientError && e.code !== 'unavailable'
    ? ERROR_COPY[e.code]
    : `${what} did not work. Try again.`

/** The line under the title: how much, from where, and what arrived this week. */
export function driveSummary(items: DriveItem[]): string {
  const files = items.filter((d) => d.kind !== 'folder')
  if (!items.length) return 'Nothing here yet'
  const apps = new Set(items.map((d) => d.app)).size
  const size = files.reduce((n, d) => n + (d.sizeBytes ?? 0), 0)
  const fresh = files.filter(
    (d) => Date.parse(d.updatedAt) >= now() - WEEK,
  ).length
  return [
    `${files.length} ${files.length === 1 ? 'file' : 'files'} from ${apps} ${apps === 1 ? 'product' : 'products'}`,
    bytes(size) || null,
    fresh ? `${fresh} changed this week` : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

/**
 * Finishes one in-place edit: saves it, then closes it and focuses the row it named. `session` counts edits begun,
 * read when this one finishes; if another edit began while the save was out (a rename blurred by New folder), that
 * edit is left open and keeps focus. Resolves false when Drive refused it, so the edit can stay open.
 */
export async function finishEdit(
  session: { current: number },
  save: () => Promise<string | false>,
  done: { close: () => void; focus: (id: string) => void },
): Promise<boolean> {
  const mine = session.current
  const focus = await save()
  if (focus === false) return false
  if (session.current !== mine) return true
  done.close()
  done.focus(focus)
  return true
}

/** The cache key of one listing, so the page, the move picker and tests agree on it. */
export function driveKey(at: {
  folder?: string
  space?: DriveSpaceChoice
  trash?: boolean
}): string {
  const mine = at.space && at.space !== 'workspace' ? `:${at.space}` : ''
  return at.trash
    ? `drive:trash${mine}`
    : at.folder
      ? `drive:${at.folder}`
      : `drive${mine}`
}

/** The space a page address names: the workspace's unless a team workspace names the viewer's own or a team's. */
export function spaceFrom(
  raw: string | null,
  personal: boolean,
): DriveSpaceChoice {
  if (personal || !raw) return 'workspace'
  return raw === 'private' || /^team:[A-Za-z0-9_]{1,64}$/.test(raw)
    ? (raw as DriveSpaceChoice)
    : 'workspace'
}

/** The spaces the switcher offers: the workspace's, the viewer's own, then each team they are in, by name. */
export function spaceOptions(
  people: { members: Member[]; teams: Team[] } | null,
  viewerId: string | undefined,
): { value: DriveSpaceChoice; label: string }[] {
  const mine = new Set(
    people?.members.find((m) => m.id === viewerId)?.teams ?? [],
  )
  const teams = (people?.teams ?? [])
    .filter((t) => mine.has(t.id))
    .sort((a, b) => a.name.localeCompare(b.name))
  return [
    { value: 'workspace', label: 'Workspace' },
    { value: 'private', label: 'Only me' },
    ...teams.map((t) => ({ value: `team:${t.id}` as const, label: t.name })),
  ]
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

interface UploadRow {
  key: string
  file: File
  sent: number
  state: 'sending' | 'failed' | 'done'
  error?: string
  handle?: string
  stop?: AbortController
}

/** Uploads in flight on this page: each with its progress, a retry that resumes, and a way to stop it. */
function useUploads(onDone: () => void) {
  const client = useClient()
  const [rows, setRows] = useState<UploadRow[]>([])
  const patch = (key: string, p: Partial<UploadRow>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)))
  const run = (
    row: UploadRow,
    target: {
      folder: string | null
      space: DriveSpaceChoice
      replace?: string
    },
  ) => {
    const stop = new AbortController()
    patch(row.key, { state: 'sending', error: undefined, stop })
    uploadFile(client, row.file, target, {
      handle: row.handle,
      signal: stop.signal,
      onHandle: (handle) => patch(row.key, { handle }),
      onProgress: (sent) => patch(row.key, { sent }),
    }).then(
      () => {
        patch(row.key, { state: 'done', sent: row.file.size, stop: undefined })
        onDone()
      },
      (e: unknown) => {
        if (stop.signal.aborted) return
        // A handle Drive no longer knows cannot resume: the next try begins again.
        const gone =
          e instanceof ClientError &&
          (e.code === 'not_found' || e.code === 'conflict')
        patch(row.key, {
          state: 'failed',
          error: failed(e, 'The upload'),
          stop: undefined,
          ...(gone ? { handle: undefined } : {}),
        })
      },
    )
  }
  const targets = useRef(
    new Map<
      string,
      { folder: string | null; space: DriveSpaceChoice; replace?: string }
    >(),
  )
  return {
    rows,
    add(
      files: File[],
      target: {
        folder: string | null
        space: DriveSpaceChoice
        replace?: string
      },
    ) {
      const fresh = files.map((file, i) => ({
        key: `${Date.now()}-${i}-${file.name}`,
        file,
        sent: 0,
        state: 'sending' as const,
      }))
      setRows((rs) => [...rs, ...fresh])
      for (const row of fresh) {
        targets.current.set(row.key, target)
        run(row, target)
      }
    },
    retry(row: UploadRow) {
      run(row, targets.current.get(row.key)!)
    },
    cancel(row: UploadRow) {
      row.stop?.abort()
      if (row.handle)
        void client.driveAbortUpload(row.handle).catch(() => undefined)
      setRows((rs) => rs.filter((r) => r.key !== row.key))
    },
    dismiss(key: string) {
      setRows((rs) => rs.filter((r) => r.key !== key))
    },
    clear() {
      setRows((rs) => rs.filter((r) => r.state !== 'done'))
    },
  }
}

export function DrivePage() {
  const { viewer } = useShell()
  const client = useClient()
  const [params, setParams] = useSearchParams()
  const folder = params.get('folder') ?? undefined
  const trash = params.get('view') === 'trash'
  const personal = viewer?.workspace.personal ?? true
  const manager =
    !personal &&
    (viewer?.workspace.role === 'owner' || viewer?.workspace.role === 'admin')
  const linkKeeper = mayAllowEditLinks(viewer?.workspace.role)
  const space = spaceFrom(params.get('space'), personal)
  // Only me, or a team, goes with every step: into folders, up the breadcrumbs, into the trash and back.
  const own = space !== 'workspace' ? { space } : {}
  const people = useResource(personal ? 'members:none' : 'members', (c) =>
    personal ? Promise.resolve({ members: [], teams: [] }) : c.members(),
  )
  const spaces = spaceOptions(
    people.status === 'ready' ? people.data : null,
    viewer?.person.id,
  )
  const at = trash ? { trash: true, ...own } : folder ? { folder } : own
  const r = useResource(driveKey(at), (c) => c.drive(at))
  const usage = useResource('drive:usage', (c) => c.driveUsage())
  const [q, setQ] = useState('')
  const query = useDebounced(q.trim(), 250)
  const found = useResource(`drive:search:${query}`, (c) =>
    query ? c.driveSearch(query) : Promise.resolve([]),
  )
  const results = found.status === 'ready' ? found.data : null
  const [error, setError] = useState<string | null>(null)
  // The one row whose name is being edited in place.
  const [editing, setEditing] = useState<string | null>(null)
  // Moving or copying: the same picker of where it goes.
  const [moving, setMoving] = useState<{
    item: DriveItem
    copy: boolean
  } | null>(null)
  // One passing line over the page (a copy made, with its undo), gone after a few seconds.
  const [status, setStatus] = useState<{
    text: string
    undo?: () => Promise<void>
  } | null>(null)
  const [activity, setActivity] = useState(false)
  const [endLinks, setEndLinks] = useState(false)
  const editLinksOn = usage.status === 'ready' && usage.data.editLinks === true
  // Held while the pointer or focus is on it, so its Undo is never pulled away from under a hand.
  const [held, setHeld] = useState(false)
  useEffect(() => {
    if (!status || held) return
    const t = setTimeout(() => setStatus(null), STATUS_MS)
    return () => clearTimeout(t)
  }, [status, held])
  // What an undo answers when it left something alone: why, only when that helps; otherwise that it did not happen.
  const undid = (back: { skipped: number; reasons: string[] }) => {
    if (back.reasons.includes('changed_since'))
      setStatus({ text: 'Not undone: someone added to it since.' })
    else if (back.skipped > 0) setStatus({ text: 'Not undone.' })
  }
  const [sharing, setSharing] = useState<DriveItem | null>(null)
  // Deleting forever, with whether it loses the last copy of the bytes, asked before the sheet opens (decision 22),
  // so its sentence is whole when it appears.
  // Null when Drive could not say: the sheet then makes no claim either way.
  const [purging, setPurging] = useState<{
    item: DriveItem
    lastCopy: boolean | null
  } | null>(null)
  const askPurge = (item: DriveItem) =>
    void client.drivePurgeCheck(item.id).then(
      (v) => setPurging({ item, lastCopy: v.lastCopy }),
      () => setPurging({ item, lastCopy: null }),
    )
  // Into the trash, with the way back in the same passing status a copy uses.
  const toTrash = (d: DriveItem) =>
    void act('Moving to the trash', async () => {
      await client.driveTrash(d.id)
      setStatus({
        text: 'Moved to trash',
        undo: () => client.driveRestore(d.id),
      })
    })
  // Into a folder, from a drop, the row menu or the picker, with the way back in the same passing status.
  const moveTo = (d: DriveItem, to: string | null, toName: string) =>
    act('Moving', async () => {
      const from = moveFrom(d, { space: home, folder: folder ?? null }).start
      await client.driveMove(d.id, to)
      if (to) recentFolders = withRecent(recentFolders, to)
      setStatus({
        text: `Moved to ${toName}`,
        undo: () => client.driveMove(d.id, from),
      })
    })
  // A name edited in place: a new folder is made with it, a file is renamed to it; null keeps things as they were.
  // False when Drive refused it (the reason is on the page), so the edit stays open.
  // Which edit is open, counted, so a save that lands after another edit began never closes or refocuses that one.
  const session = useRef(0)
  const edit = (id: string | null) => {
    session.current++
    setEditing(id)
  }
  const named = (d: DriveItem, name: string | null): Promise<boolean> =>
    finishEdit(
      session,
      async () => {
        if (d.id === NEW_FOLDER) {
          if (name === null) return d.id
          let made: DriveItem | null = null
          if (
            !(await act(
              'Making the folder',
              async () =>
                (made = await client.driveNewFolder({
                  name,
                  parent: folder ?? null,
                  ...(folder ? {} : { space: home }),
                })),
            ))
          )
            return false
          return made!.id
        }
        if (
          name !== null &&
          name !== d.name &&
          !(await act('Renaming', () => client.driveRename(d.id, name)))
        )
          return false
        return d.id
      },
      { close: () => edit(null), focus: focusRow },
    )
  // A new folder's row appears at once at the top, named something nothing here is, with the name selected to type over.
  const newFolder = () => {
    setQ('')
    edit(NEW_FOLDER)
  }
  const [dragging, setDragging] = useState(false)
  // Bumped when anything changes, so an open file sheet reads its versions again.
  const [tick, setTick] = useState(0)
  const picker = useRef<HTMLInputElement>(null)
  const refresh = () => {
    setTick((t) => t + 1)
    r.reload()
    usage.reload()
    if (query) found.reload()
  }
  const uploads = useUploads(refresh)
  const view = r.status === 'ready' ? r.data : null
  const draft: DriveItem | null =
    editing === NEW_FOLDER
      ? {
          id: NEW_FOLDER,
          urn: 'urn:admetos:drive:folder:new' as DriveItem['urn'],
          name: freshFolderName(view?.items ?? []),
          kind: 'folder',
          sizeBytes: null,
          app: 'drive',
          updatedAt: new Date(now()).toISOString(),
          by: { kind: 'user', name: viewer?.person.name ?? null },
        }
      : null
  // Inside a folder, its own space decides (a folder opened from search may be in either).
  const home: DriveSpaceChoice = view?.folder?.space ?? space
  const go = (next: Record<string, string>) =>
    setParams(
      home !== 'workspace' && !personal ? { ...next, space: home } : next,
    )
  const here = { folder: folder ?? null, space: home }
  const act = async (what: string, work: () => Promise<unknown>) => {
    setError(null)
    try {
      await work()
      refresh()
      return true
    } catch (e) {
      setError(failed(e, what))
      return false
    }
  }
  const title = trash
    ? 'Trash'
    : (view?.folder?.name ?? (folder ? 'Folder' : 'Drive'))
  const parent = view?.path.at(-1)
  const up =
    trash || folder ? () => go(parent ? { folder: parent.id } : {}) : null
  const searching = query.length > 0 && !trash
  const onFiles = (list: FileList | null) => {
    if (!list?.length || trash) return
    uploads.add([...list], here)
  }
  return (
    <div
      onDragOver={(e) => {
        if (trash || !e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDragging(false)}
      onDrop={(e) => {
        if (trash) return
        e.preventDefault()
        setDragging(false)
        onFiles(e.dataTransfer.files)
      }}
    >
      <Prose>
        <Prose>
          <PageHead
            crumb="Drive"
            back={
              up ? (
                <InlineLink
                  href={`${import.meta.env.BASE_URL}drive`}
                  onClick={(e) => {
                    e.preventDefault()
                    up()
                  }}
                >
                  <ChevronLeft size={14} />
                  {trash ? 'Drive' : (parent?.name ?? 'Drive')}
                </InlineLink>
              ) : undefined
            }
            title={title}
            // At the top the tiles carry the figures (space used comes from one place, the meter); a folder has no tiles, so its line counts what is in it.
            sub={
              dragging
                ? 'Drop to upload here'
                : view && view.items.length && !trash && folder
                  ? driveSummary(view.items)
                  : ' '
            }
            actions={
              trash ? null : (
                <>
                  {/* The page's rarer places sit behind one button; the activity log is for owners and admins only. */}
                  <Menu
                    label="More"
                    items={[
                      ...(manager
                        ? [
                            {
                              label: 'Activity',
                              onSelect: () => setActivity(true),
                            },
                          ]
                        : []),
                      { label: 'Trash', onSelect: () => go({ view: 'trash' }) },
                      ...(linkKeeper && editLinksOn
                        ? [
                            {
                              label: 'Turn off edit links',
                              separator: true,
                              onSelect: () => setEndLinks(true),
                            },
                          ]
                        : []),
                    ]}
                    trigger={({ triggerProps }) => (
                      <IconButton
                        {...triggerProps}
                        label="More"
                        icon={<More />}
                      />
                    )}
                  />
                  <Button size="sm" aria-label="New folder" onClick={newFolder}>
                    <Add />
                    <span>New folder</span>
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    aria-label="Upload"
                    onClick={() => picker.current?.click()}
                  >
                    <Upload />
                    <span>Upload</span>
                  </Button>
                  <input
                    ref={picker}
                    type="file"
                    multiple
                    hidden
                    aria-label="Choose files to upload"
                    onChange={(e) => {
                      onFiles(e.currentTarget.files)
                      e.currentTarget.value = ''
                    }}
                  />
                </>
              )
            }
          />
          {error ? (
            <Text as="p" role="alert">
              {error}
            </Text>
          ) : null}
          {uploads.rows.length ? <Uploads u={uploads} /> : null}
          {trash ? null : (
            // Mounted once, outside the results: typing never loses focus while results swap or load.
            <Prose>
              {!personal && !folder && !searching ? (
                <Segmented
                  label="Space"
                  value={space}
                  onChange={(v) =>
                    setParams(v !== 'workspace' ? { space: v } : {})
                  }
                  options={spaces}
                />
              ) : (
                <span aria-hidden />
              )}
              <SearchField label="Search Drive" value={q} onChange={setQ} />
            </Prose>
          )}
          {searching ? (
            // The last results stay while the next ones load, rather than skeletons.
            results ? (
              <Files
                items={results}
                title="Results"
                q={query}
                trash={false}
                path={null}
                onFolder={(id) => go({ folder: id })}
                onAct={act}
                editing={editing}
                onEdit={edit}
                onName={named}
                onMove={(item, copy) =>
                  setMoving({ item, copy: copy === true })
                }
                onMoveTo={moveTo}
                onShare={setSharing}
                onPurge={askPurge}
                onTrash={toTrash}
              />
            ) : (
              <Load r={found} rows={6}>
                {(items) => (
                  <Files
                    items={items}
                    title="Results"
                    q={query}
                    trash={false}
                    path={null}
                    onFolder={(id) => go({ folder: id })}
                    onAct={act}
                    editing={editing}
                    onEdit={edit}
                    onName={named}
                    onMove={(item, copy) =>
                      setMoving({ item, copy: copy === true })
                    }
                    onMoveTo={moveTo}
                    onShare={setSharing}
                    onPurge={askPurge}
                    onTrash={toTrash}
                  />
                )}
              </Load>
            )
          ) : (
            <Load r={r} rows={8}>
              {(v) =>
                v.items.length || draft ? (
                  <>
                    {folder || trash ? null : (
                      <Kpis
                        items={v.items}
                        solo={personal}
                        usage={usage.status === 'ready' ? usage.data : null}
                      />
                    )}
                    <Files
                      items={v.items}
                      title={
                        trash
                          ? 'In the trash'
                          : folder
                            ? 'In this folder'
                            : 'Every file'
                      }
                      q=""
                      trash={trash}
                      path={folder ? v : null}
                      onCrumb={(id) => go(id ? { folder: id } : {})}
                      onFolder={(id) => go({ folder: id })}
                      onAct={act}
                      editing={editing}
                      draft={draft}
                      onEdit={edit}
                      onName={named}
                      onMove={(item, copy) =>
                        setMoving({ item, copy: copy === true })
                      }
                      onMoveTo={moveTo}
                      onShare={setSharing}
                      onPurge={askPurge}
                      onTrash={toTrash}
                    />
                  </>
                ) : trash ? (
                  <Empty title="The trash is empty">
                    Trashed files stay here for 30 days.
                  </Empty>
                ) : folder ? (
                  <Empty
                    title="This folder is empty"
                    action={
                      <Button onClick={() => picker.current?.click()}>
                        Upload
                      </Button>
                    }
                  >
                    Upload a file or drop one here.
                  </Empty>
                ) : (
                  <Empty
                    title="No files yet"
                    action={
                      <Button
                        variant="primary"
                        onClick={() => picker.current?.click()}
                      >
                        Upload
                      </Button>
                    }
                  >
                    What you and your agents make in any product lands here,
                    kept by Admetos Drive.
                  </Empty>
                )
              }
            </Load>
          )}
        </Prose>
        {moving ? (
          <MoveSheet
            item={moving.item}
            verb={moving.copy ? 'Copy' : 'Move'}
            {...moveFrom(moving.item, { space: home, folder: folder ?? null })}
            onClose={() => setMoving(null)}
            onMove={(to, toName) => {
              const { item, copy } = moving
              const place = {
                space: moveFrom(item, { space: home, folder: folder ?? null })
                  .space,
                folder: to,
              }
              if (!copy) return moveTo(item, to, toName)
              // A copy is made at once; undo takes it back (a folder's undo leaves alone what others added since).
              if (item.kind !== 'folder')
                return act('Copying', async () => {
                  const made = await client.driveCopy(item.id, place)
                  setStatus({
                    text: `Copied ${item.name}`,
                    undo: () => client.driveTrash(made.id),
                  })
                })
              return act('Copying', async () => {
                const plan = await client.drivePlanCopy(item.id, place)
                const done = await client.driveApplyPlan({
                  plan: plan.plan,
                  digest: plan.digest,
                  count: plan.count,
                })
                setStatus({
                  text: `Copied ${item.name}`,
                  undo: async () =>
                    undid(await client.driveApplyPlan(done.undo)),
                })
              })
            }}
          />
        ) : null}
        {sharing ? (
          <ShareSheet
            item={sharing}
            solo={personal}
            workspace={viewer?.workspace.name ?? 'this workspace'}
            editLinks={
              usage.status === 'ready' && usage.data.editLinks === true
            }
            manager={linkKeeper}
            onEditLinks={() => usage.reload()}
            onChange={refresh}
            onClose={() => setSharing(null)}
          />
        ) : null}
        {activity ? <ActivitySheet onClose={() => setActivity(false)} /> : null}
        {endLinks && usage.status === 'ready' ? (
          <EndEditLinksSheet
            workspace={viewer?.workspace.name ?? 'this workspace'}
            count={usage.data.editLinkCount ?? 0}
            onDone={() => {
              usage.reload()
              refresh()
            }}
            onClose={() => setEndLinks(false)}
          />
        ) : null}
        <Modal
          open={purging !== null}
          onClose={() => setPurging(null)}
          title="Delete forever"
          footer={
            <>
              <Button onClick={() => setPurging(null)}>Cancel</Button>
              <Button
                variant="danger"
                onClick={() => {
                  const p = purging
                  setPurging(null)
                  if (p)
                    void act('Deleting', () => client.drivePurge(p.item.id))
                }}
              >
                Delete forever
              </Button>
            </>
          }
        >
          <Text as="p">
            {purging?.item.name} and every version of it will be gone. This
            cannot be undone.
            {purging?.lastCopy === true ? ' No other copy is in Drive.' : ''}
          </Text>
        </Modal>
        {status ? (
          <div
            role="status"
            onPointerEnter={() => setHeld(true)}
            onPointerLeave={() => setHeld(false)}
            onFocus={() => setHeld(true)}
            onBlur={() => setHeld(false)}
          >
            <Prose>
              <span>{status.text}</span>
              {status.undo ? (
                <Control
                  variant="ghost"
                  type="button"
                  onClick={() => {
                    const u = status.undo!
                    setHeld(false)
                    setStatus(null)
                    void act('Undoing', u)
                  }}
                >
                  Undo
                </Control>
              ) : null}
            </Prose>
          </div>
        ) : null}
        <FileSheet
          tick={tick}
          onUpload={(file, replace) =>
            uploads.add([file], { ...here, replace })
          }
          onShare={setSharing}
          onAct={act}
        />
      </Prose>
    </div>
  )
}

function Kpis({
  items,
  solo,
  usage,
}: {
  items: DriveItem[]
  solo: boolean
  usage: { bytes: number; quota: number } | null
}) {
  const files = items.filter((d) => d.kind !== 'folder')
  const week = files.filter((d) => Date.parse(d.updatedAt) >= now() - WEEK)
  const byAgents = files.filter((d) => d.by.kind === 'agent').length
  const people = files.filter((d) => d.by.kind === 'user').length
  return (
    <Prose>
      <StatTile
        icon={DriveIcon}
        label="Files"
        value={files.length}
        foot={`${items.length - files.length} ${items.length - files.length === 1 ? 'folder' : 'folders'} at the top`}
      />
      <StatTile
        icon={Gauge}
        label="Space used"
        value={usage ? bytes(usage.bytes) || '0 B' : 'None'}
        meter={
          usage && usage.quota ? (
            <TickMeter
              value={usage.bytes}
              max={usage.quota}
              label={`${bytes(usage.bytes) || '0 B'} of ${bytes(usage.quota)} used`}
            />
          ) : null
        }
        foot={usage ? `of ${bytes(usage.quota)}` : 'Nothing stored'}
      />
      <StatTile
        icon={Document}
        label="Changed this week"
        value={week.length}
        foot={
          week.length
            ? `Newest: ${[...week].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]!.name}`
            : 'Nothing new'
        }
      />
      <StatTile
        icon={Bot}
        label="Made by agents"
        value={
          files.length
            ? (byAgents / files.length).toLocaleString(undefined, {
                style: 'percent',
              })
            : 'None'
        }
        meter={
          files.length ? (
            <TickMeter
              value={byAgents}
              max={files.length}
              label={`${byAgents} of ${files.length} made by agents`}
            />
          ) : null
        }
        foot={`${byAgents} by agents, ${people} by ${solo ? 'you' : 'people'}`}
      />
    </Prose>
  )
}

function Uploads({ u }: { u: ReturnType<typeof useUploads> }) {
  const done = u.rows.filter((r) => r.state === 'done').length
  return (
    <Section
      title="Uploads"
      meta={`${done} of ${u.rows.length} done`}
      actions={
        done ? (
          <Button size="sm" variant="ghost" onClick={u.clear}>
            Clear
          </Button>
        ) : null
      }
    >
      <ListGroup>
        {u.rows.map((row) => (
          <ListGroup.Item key={row.key}>
            <Prose>
              <span>
                <span>{row.file.name}</span>
                <Text
                  as="span"
                  color="error"
                  role={row.state === 'failed' ? 'alert' : undefined}
                >
                  {row.state === 'failed'
                    ? row.error
                    : row.state === 'done'
                      ? `Uploaded · ${bytes(row.file.size) || '0 B'}`
                      : `${bytes(row.sent) || '0 B'} of ${bytes(row.file.size) || '0 B'}`}
                </Text>
              </span>
              {row.state === 'sending' ? (
                <span>
                  <TickMeter
                    value={row.sent}
                    max={Math.max(1, row.file.size)}
                    label={`${row.file.name}: ${bytes(row.sent) || '0 B'} sent`}
                  />
                </span>
              ) : null}
              {row.state === 'failed' ? (
                <Button size="sm" onClick={() => u.retry(row)}>
                  Retry
                </Button>
              ) : null}
              {row.state === 'sending' ? (
                <Button size="sm" variant="ghost" onClick={() => u.cancel(row)}>
                  Cancel
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => u.dismiss(row.key)}
                >
                  Dismiss
                </Button>
              )}
            </Prose>
          </ListGroup.Item>
        ))}
      </ListGroup>
    </Section>
  )
}

type Tab = 'all' | 'document' | 'data' | 'image' | 'code' | 'folder'
const TABS: Record<Tab, (d: DriveItem) => boolean> = {
  all: () => true,
  document: (d) => d.kind === 'document',
  data: (d) => d.kind === 'data',
  image: (d) => d.kind === 'image',
  code: (d) => d.kind === 'code',
  folder: (d) => d.kind === 'folder',
}
const TAB_LABEL: Record<Tab, string> = {
  all: 'All',
  document: 'Documents',
  data: 'Data',
  image: 'Images',
  code: 'Code',
  folder: 'Folders',
}

interface FilesProps {
  items: DriveItem[]
  title: string
  q: string
  trash: boolean
  /** The folder being shown, for the trail of folders above it. */
  path: DriveFolderView | null
  onCrumb?: (id: string | null) => void
  onFolder: (id: string) => void
  onAct: (what: string, work: () => Promise<unknown>) => Promise<boolean>
  /** The row whose name is being edited in place, and how to start that. */
  editing: string | null
  onEdit: (id: string | null) => void
  /** A new folder being named, drawn first. */
  draft?: DriveItem | null
  /** End an edit: save the name (null keeps it); false when Drive refused it, so the edit stays open. */
  onName: (d: DriveItem, name: string | null) => Promise<boolean>
  /** Move it, or with `copy`, copy it: the same picker of where it goes. */
  onMove: (d: DriveItem, copy?: boolean) => void
  /** Move it straight into a folder (a drop, or a folder named in the row menu). */
  onMoveTo: (
    d: DriveItem,
    to: string | null,
    toName: string,
  ) => Promise<boolean>
  onShare: (d: DriveItem) => void
  onPurge: (d: DriveItem) => void
  onTrash: (d: DriveItem) => void
}

function Files({
  items,
  title,
  q,
  trash,
  path,
  onCrumb,
  onFolder,
  onAct,
  editing,
  onEdit,
  draft,
  onName,
  onMove,
  onMoveTo,
  onShare,
  onPurge,
  onTrash,
}: FilesProps) {
  const client = useClient()
  const [, setParams] = useSearchParams()
  const [app, setApp] = useState('any')
  const [who, setWho] = useState<'any' | DriveItem['by']['kind']>('any')
  const apps = useMemo(
    () =>
      [...new Set(items.map((d) => d.app))].sort((a, b) =>
        appName(a).localeCompare(appName(b)),
      ),
    [items],
  )
  const narrowed = useMemo(
    () =>
      items.filter(
        (d) =>
          (app === 'any' || d.app === app) &&
          (who === 'any' || d.by.kind === who),
      ),
    [items, app, who],
  )
  const l = useListing(narrowed, {
    tabs: TABS,
    initial: 'all' as Tab,
    text: () => '',
    size: 12,
  })
  // The row being dragged, and the folder row it is over.
  const dragged = useRef<DriveItem | null>(null)
  const [over, setOver] = useState<string | null>(null)
  // Folders a row can go into straight from its menu: the ones listed beside it (not in search, where they are anywhere).
  const siblings = q.trim() ? [] : items.filter((d) => d.kind === 'folder')
  const rows = draft ? [draft, ...l.shown] : l.shown
  const show = (d: DriveItem) =>
    d.kind === 'folder'
      ? trash
        ? undefined
        : onFolder(d.id)
      : setParams((p) => (p.set('item', d.urn), p))
  // The folders beside a file, each one choice away in its menu (Drive moves files; a folder stays where it is).
  const near = (d: DriveItem) =>
    d.kind === 'folder' ? [] : recentFirst(siblings, recentFolders)
  const menu = (d: DriveItem): MenuItem[] => {
    if (trash)
      return [
        {
          label: 'Restore',
          onSelect: () =>
            void onAct('Restoring', () => client.driveRestore(d.id)),
        },
        ...(d.kind === 'folder'
          ? []
          : [
              {
                label: 'Delete forever',
                danger: true,
                onSelect: () => onPurge(d),
              },
            ]),
      ]
    const file = d.kind !== 'folder'
    const link = {
      label: 'Copy link',
      onSelect: () =>
        void navigator.clipboard?.writeText(
          `${location.origin}${import.meta.env.BASE_URL}drive?${file ? `item=${encodeURIComponent(d.urn)}` : `folder=${encodeURIComponent(d.id)}`}`,
        ),
    }
    const copy = { label: 'Make a copy', onSelect: () => onMove(d, true) }
    const toTrash = {
      label: 'Move to trash',
      danger: true,
      separator: true,
      onSelect: () => onTrash(d),
    }
    const rename = { label: 'Rename', onSelect: () => onEdit(d.id) }
    const move: MenuItem = near(d).length
      ? {
          label: 'Move to',
          items: [
            ...near(d)
              .slice(0, MOVE_TO_MAX)
              .map((f) => ({
                label: f.name,
                onSelect: () => void onMoveTo(d, f.id, f.name),
              })),
            {
              label: 'Another folder',
              separator: true,
              onSelect: () => onMove(d),
            },
          ],
        }
      : { label: 'Move to', onSelect: () => onMove(d) }
    // At most six above the trash; the rarer actions sit behind More. Opening the row is the details.
    return file
      ? [
          {
            label: 'Open',
            onSelect: () =>
              void window.open(openUrl(d.id), '_blank', 'noopener'),
          },
          rename,
          move,
          { label: 'Share', onSelect: () => onShare(d) },
          {
            label: 'More',
            items: [
              { label: 'Details', onSelect: () => show(d) },
              copy,
              link,
              { label: 'Download', href: openUrl(d.id, true) },
            ],
          },
          toTrash,
        ]
      : [
          { label: 'Open folder', onSelect: () => onFolder(d.id) },
          { label: 'Share', onSelect: () => onShare(d) },
          {
            label: 'More',
            items: [copy, link, { label: 'Download', href: zipUrl(d.id) }],
          },
          toTrash,
        ]
  }
  const columns: Column<DriveItem>[] = [
    {
      key: 'name',
      header: 'Name',

      cell: (d) => {
        const I = KIND_ICON[d.kind]
        if (editing === d.id && !trash)
          return <NameEdit d={d} icon={I} onDone={(name) => onName(d, name)} />
        return (
          <Control
            variant="ghost"
            type="button"
            data-item={d.id}
            onClick={() => show(d)}
          >
            <span data-kind={d.kind}>
              {d.thumbnail ? (
                <Thumbnail src={thumbUrl(d)} name={d.name} shape="square" />
              ) : (
                <I size={16} />
              )}
            </span>
            <span>
              <Text as="span">{d.name}</Text>
              <Text as="span" color="supporting">
                {KIND_WORD[d.kind]} · {appName(d.app)}
              </Text>
            </span>
          </Control>
        )
      },
    },
    { key: 'by', header: 'Added by', cell: (d) => <Author d={d} /> },
    {
      key: 'app',
      header: 'Product',

      cell: (d) => (
        <span>
          <BrandLogo brand={d.app} size={20} />
          <span>{appName(d.app)}</span>
        </span>
      ),
    },
    {
      key: 'size',
      header: 'Size',
      cell: (d) =>
        d.kind === 'folder' ? (
          <Text as="span" color="supporting">
            Folder
          </Text>
        ) : (
          <Text as="span" color="supporting">
            {bytes(d.sizeBytes) || 'Empty'}
          </Text>
        ),
    },
    {
      key: 'changed',
      header: trash ? 'Trashed' : 'Changed',
      cell: (d) => (
        <Text as="span" color="supporting">
          {stamp(trash && d.trashedAt ? d.trashedAt : d.updatedAt)}
        </Text>
      ),
    },
    {
      key: 'menu',
      header: 'Actions',
      cell: (d) =>
        d.id === NEW_FOLDER ? null : (
          <RowMenu label={`Actions for ${d.name}`} items={menu(d)} />
        ),
    },
  ]
  // F2 names the row in place and Delete trashes it (with an undo); a row dragged onto a folder row moves into it.
  const rowProps = (d: DriveItem): RowProps => ({
    // Drive moves files; a folder is a place to drop one.
    draggable: d.kind !== 'folder' && editing !== d.id,
    'data-drop': over === d.id || undefined,
    onKeyDown: (e) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey
      )
        return
      if (d.id === NEW_FOLDER) return
      if (e.key === 'F2' && d.kind !== 'folder') {
        e.preventDefault()
        onEdit(d.id)
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        // Focus goes on to the next row (or the one before), so the keyboard keeps its place in the list.
        const row = e.currentTarget
        const next = (
          row.nextElementSibling ?? row.previousElementSibling
        )?.querySelector<HTMLElement>('[data-item]')
        onTrash(d)
        next?.focus()
      }
    },
    onDragStart: (e) => {
      dragged.current = d
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData(DRAG_TYPE, d.id)
    },
    onDragEnd: () => {
      dragged.current = null
      setOver(null)
    },
    ...(d.kind === 'folder' && d.id !== NEW_FOLDER
      ? {
          onDragOver: (e: React.DragEvent<HTMLTableRowElement>) => {
            if (
              !e.dataTransfer.types.includes(DRAG_TYPE) ||
              dragged.current?.id === d.id
            )
              return
            e.preventDefault()
            e.stopPropagation()
            e.dataTransfer.dropEffect = 'move'
            if (over !== d.id) setOver(d.id)
          },
          onDragLeave: (e: React.DragEvent<HTMLTableRowElement>) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null))
              setOver((o) => (o === d.id ? null : o))
          },
          onDrop: (e: React.DragEvent<HTMLTableRowElement>) => {
            const item = dragged.current
            if (
              !e.dataTransfer.types.includes(DRAG_TYPE) ||
              !item ||
              item.id === d.id
            )
              return
            e.preventDefault()
            e.stopPropagation()
            dragged.current = null
            setOver(null)
            void onMoveTo(item, d.id, d.name)
          },
        }
      : {}),
  })
  const filtered = app !== 'any' || who !== 'any'
  const trail =
    path && path.path.length ? (
      <nav aria-label="Folders above">
        <Control variant="ghost" type="button" onClick={() => onCrumb?.(null)}>
          Drive
        </Control>
        {path.path.map((f) => (
          <span key={f.id}>
            <span aria-hidden>/</span>
            <Control
              variant="ghost"
              type="button"
              onClick={() => onCrumb?.(f.id)}
            >
              {f.name}
            </Control>
          </span>
        ))}
      </nav>
    ) : null
  return (
    <Section
      title={title}
      meta={
        trail ??
        (trash
          ? 'Restored items go back where they were'
          : `Folders first, then newest · showing ${l.shown.length} of ${l.rows.length}`)
      }
    >
      <Prose>
        <Segmented
          label="Files by kind"
          value={l.tab}
          onChange={l.setTab}
          options={(Object.keys(TABS) as Tab[]).map((t) => ({
            value: t,
            label: TAB_LABEL[t],
            count: l.count(t),
          }))}
        />
        <Prose>
          <FilterMenu
            label="Product"
            value={app}
            options={[
              { value: 'any', label: 'Every product' },
              ...apps.map((a) => ({ value: a, label: appName(a) })),
            ]}
            onChange={(v) => {
              setApp(v)
              l.reset()
            }}
          />
          <FilterMenu
            label="Added by"
            value={who}
            options={[
              { value: 'any', label: 'Anyone' },
              { value: 'agent', label: 'Agents' },
              { value: 'user', label: 'People' },
              { value: 'app', label: 'Products' },
            ]}
            onChange={(v) => {
              setWho(v)
              l.reset()
            }}
          />
        </Prose>
      </Prose>
      {rows.length ? (
        <DataTable
          label="Files"
          columns={columns}
          rows={rows}
          rowKey={(d) => d.id}
          rowProps={trash ? undefined : rowProps}
        />
      ) : (
        <EmptyNote>
          {q.trim() && !trash
            ? `No file matches “${q.trim()}”.`
            : filtered
              ? 'No file here with these filters.'
              : `No ${TAB_LABEL[l.tab].toLowerCase()} here.`}
        </EmptyNote>
      )}
      {/* No size here: a sum of what is listed is not the space used, and the space used tile is the one figure for that. */}
      <TableFoot
        shown={l.shown.length}
        total={l.rows.length}
        page={l.page}
        pages={l.pages}
        onPage={l.setPage}
      />
    </Section>
  )
}

/** One file, by ?item=<urn>: what it is, its versions (any can come back), and who it is shared with. */
function FileSheet({
  tick,
  onUpload,
  onShare,
  onAct,
}: {
  tick: number
  onUpload: (file: File, replace: string) => void
  onShare: (d: DriveItem) => void
  onAct: (what: string, work: () => Promise<unknown>) => Promise<boolean>
}) {
  const [params, setParams] = useSearchParams()
  const urn = params.get('item')
  const id =
    urn && /^urn:admetos:drive:file:/.test(urn)
      ? urn.slice('urn:admetos:drive:file:'.length)
      : null
  const close = () => setParams((p) => (p.delete('item'), p), { replace: true })
  return (
    <Sheet
      open={id !== null}
      onClose={close}
      title={<FileTitle id={id} />}
      aside={<FilePresence id={id} />}
    >
      {id ? (
        <FileDetail
          key={tick}
          id={id}
          onUpload={onUpload}
          onShare={onShare}
          onAct={onAct}
        />
      ) : null}
    </Sheet>
  )
}

/** Who else has this file open (ADR 0073): the file's room, which Drive's sharing opens. */
function FilePresence({ id }: { id: string | null }) {
  return <PresenceStack subject={id ? { kind: 'file', id, title: '' } : null} />
}

function FileTitle({ id }: { id: string | null }) {
  const r = useResource(`drive:file:${id ?? ''}`, (c) =>
    id ? c.driveFile(id) : Promise.reject(new ClientError('not_found')),
  )
  return <>{r.status === 'ready' ? r.data.item.name : 'File'}</>
}

function FileDetail({
  id,
  onUpload,
  onShare,
  onAct,
}: {
  id: string
  onUpload: (file: File, replace: string) => void
  onShare: (d: DriveItem) => void
  onAct: (what: string, work: () => Promise<unknown>) => Promise<boolean>
}) {
  const client = useClient()
  const r = useResource(`drive:file:${id}`, (c) => c.driveFile(id))
  const picker = useRef<HTMLInputElement>(null)
  const after = (what: string, work: () => Promise<unknown>) =>
    void onAct(what, work).then((ok) => ok && r.reload())
  return (
    <Load r={r} rows={6}>
      {(f: DriveFileDetail) => (
        <Prose>
          {f.item.thumbnail ? (
            <Carousel_001
              images={[{ src: thumbUrl(f.item), alt: f.item.name }]}
              label={f.item.name}
            />
          ) : null}
          <Prose>
            <OpenButton id={f.item.id} />
            <Control asChild variant="primary">
              <a href={openUrl(f.item.id, true)}>Download</a>
            </Control>
            <Button onClick={() => onShare(f.item)}>Share</Button>
            <Button variant="ghost" onClick={() => picker.current?.click()}>
              <Upload />
              New version
            </Button>
            <input
              ref={picker}
              type="file"
              hidden
              aria-label="Choose a new version"
              onChange={(e) => {
                const file = e.currentTarget.files?.[0]
                e.currentTarget.value = ''
                if (file) onUpload(file, f.item.id)
              }}
            />
          </Prose>
          <Facts
            rows={[
              ['Kind', KIND_WORD[f.item.kind]],
              ['Size', bytes(f.item.sizeBytes) || 'Empty'],
              [
                'Product',
                <span key="p">
                  <BrandLogo brand={f.item.app} size={20} />
                  {appName(f.item.app)}
                </span>,
              ],
              ['Added by', <Author key="a" d={f.item} />],
              ['Changed', stamp(f.item.updatedAt)],
            ]}
          />
          <Prose>
            <Text as="h3" variant="heading-xs">
              Versions
            </Text>
            <ListGroup>
              {f.versions.map((v) => (
                <ListGroup.Item key={v.id}>
                  <Prose>
                    <span>
                      Version {v.version} · {stamp(v.at)} ·{' '}
                      {bytes(v.bytes) || 'Empty'}
                    </span>
                    {v.current ? (
                      <Text as="span" color="supporting">
                        Current
                      </Text>
                    ) : (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          after('Restoring the version', () =>
                            client.driveRestoreVersion(f.item.id, v.id),
                          )
                        }
                      >
                        Restore
                      </Button>
                    )}
                  </Prose>
                </ListGroup.Item>
              ))}
            </ListGroup>
          </Prose>
          <Prose>
            <Text as="h3" variant="heading-xs">
              Shared with
            </Text>
            {f.shares.length ? (
              <Shares
                shares={f.shares}
                onRemove={(s) =>
                  after('Removing access', () => client.driveUnshare(s.id))
                }
              />
            ) : (
              <Text as="p">Only people with access to this folder.</Text>
            )}
          </Prose>
          <History target={f.item.id} />
          <Discussion subject={fileSubject(f)} />
        </Prose>
      )}
    </Load>
  )
}

/**
 * Open, and beside it the other apps that open this file (ADR 0053 decision 25), as one split button. Drive's own
 * open is the default and is never listed again; with no other app there is only the button.
 */
function OpenButton({ id }: { id: string }) {
  const r = useResource(`drive:open-with:${id}`, (c) => c.driveOpenWith(id))
  const others =
    r.status === 'ready' ? r.data.filter((o) => o.app !== 'drive') : []
  const open = (
    <Button
      variant="primary"
      onClick={() => window.open(openUrl(id), '_blank', 'noopener')}
    >
      Open
    </Button>
  )
  if (!others.length) return open
  return (
    <span>
      {open}
      <Menu
        label="Open with"
        align="start"
        items={others.map((o) => ({
          label: `Open in ${o.label}`,
          onSelect: () => void window.open(o.url, '_blank', 'noopener'),
        }))}
        trigger={({ triggerProps }) => (
          <IconButton
            {...triggerProps}
            label="Open with"
            icon={<ChevronDown />}
          />
        )}
      />
    </span>
  )
}

/** An item's own history, folded until asked for: it loads only then. */
function History({ target }: { target: string }) {
  const [open, setOpen] = useState(false)
  return open ? (
    <Activity target={target} />
  ) : (
    // Text-aligned with the section headings: no inset of its own, the hover wash reaching out past the text.
    <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
      Show history
    </Button>
  )
}

// Each action in plain words, given what it was done to ("Reports", or "this folder" on the item's own history).
// An action with no phrase here is not shown at all, so an internal name never reaches the page.
const ACTION_WORD: Record<string, (it: string | null) => string> = {
  'file.created': (it) => (it ? `added ${it}` : 'added it'),
  'file.versioned': (it) =>
    it ? `added a version of ${it}` : 'added a version',
  'file.copied': (it) => (it ? `made ${it} as a copy` : 'made it as a copy'),
  'file.renamed': (it) => (it ? `renamed ${it}` : 'renamed it'),
  'file.moved': (it) => (it ? `moved ${it}` : 'moved it'),
  'file.trashed': (it) =>
    it ? `moved ${it} to the trash` : 'moved it to the trash',
  'file.restored': (it) => (it ? `restored ${it}` : 'restored it'),
  'file.deleted': (it) => (it ? `deleted ${it} forever` : 'deleted it forever'),
  'file.version_restored': (it) =>
    it ? `restored an earlier version of ${it}` : 'restored an earlier version',
  'file.shared': (it) => (it ? `shared ${it}` : 'shared it'),
  'file.unshared': (it) => (it ? `removed access to ${it}` : 'removed access'),
  'folder.created': (it) => (it ? `made ${it}` : 'made it'),
  'folder.copied': (it) => (it ? `made ${it} as a copy` : 'made it as a copy'),
  'folder.trashed': (it) =>
    it ? `moved ${it} to the trash` : 'moved it to the trash',
  'folder.restored': (it) => (it ? `restored ${it}` : 'restored it'),
  'folder.deleted': (it) =>
    it ? `deleted ${it} forever` : 'deleted it forever',
  'folder.shared': (it) => (it ? `shared ${it}` : 'shared it'),
  'folder.unshared': (it) =>
    it ? `removed access to ${it}` : 'removed access',
  'folder.remembered': (it) => `let agents use ${it ?? 'this folder'}`,
  'folder.forgotten': (it) => `stopped agents using ${it ?? 'this folder'}`,
  'edit_links.set': () => 'changed whether links allow editing',
  'quota.set': () => 'changed the storage limit',
}
const BY_WORD: Record<
  Exclude<DriveActivityRow['by']['kind'], 'system'>,
  string
> = {
  user: 'Someone',
  agent: 'An agent',
  app: 'An app',
  link: 'Someone with a link',
}

const NAME = '\u0001'

/** One row of activity as who did it, the words around the item's name, and the name, so a long name or actor can be cut and the verb never is; null for an action that has no words. */
export function activityParts(
  a: DriveActivityRow,
  withTarget: boolean,
): { who: string; before: string; name: string; after: string } | null {
  const phrase = ACTION_WORD[a.action]
  if (!phrase) return null
  const name = withTarget ? a.targetName : null
  let what = phrase(name ? NAME : null)
  // Drive's own work (the trash emptying itself) names no one.
  const who = a.by.kind === 'system' ? '' : (a.by.name ?? BY_WORD[a.by.kind])
  if (!who) what = what.charAt(0).toUpperCase() + what.slice(1)
  const [before, after = ''] = what.split(NAME)
  return {
    who,
    before: before!,
    name: name && what.includes(NAME) ? name : '',
    after,
  }
}

/** One row of activity in words, or null for an action that has none (and is then not shown). */
export function activityLine(
  a: DriveActivityRow,
  withTarget: boolean,
): string | null {
  const p = activityParts(a, withTarget)
  return p ? (p.who ? `${p.who} ` : '') + p.before + p.name + p.after : null
}

/** What happened (ADR 0053 decision 23): a file's or folder's own rows, or the workspace's for an owner or admin. */
function Activity({ target }: { target: string | null }) {
  const client = useClient()
  const r = useResource(`drive:activity:${target ?? 'all'}`, (c) =>
    c.driveActivity(target),
  )
  const [more, setMore] = useState<{
    items: DriveActivityRow[]
    cursor: string | null
  } | null>(null)
  if (r.status === 'error' && r.error.code === 'forbidden')
    return (
      <EmptyNote>
        Only owners and admins see the workspace’s activity.
      </EmptyNote>
    )
  return (
    <Prose>
      {target ? (
        <Text as="h3" variant="heading-xs">
          Activity
        </Text>
      ) : null}
      <Load r={r} rows={3}>
        {(page) => {
          const items = [...page.items, ...(more?.items ?? [])].flatMap((a) => {
            const line = activityParts(a, target === null)
            return line ? [{ ...a, line }] : []
          })
          const cursor = more ? more.cursor : page.cursor
          return items.length ? (
            <>
              <ListGroup>
                {items.map((a) => (
                  <ListGroup.Item key={a.id}>
                    <Prose>
                      {/* Only the names give way; the words between them never do. Spaces are kept as gaps, since a cut span drops its edge spaces. */}
                      <span>
                        {a.line.who ? <span>{a.line.who}</span> : null}
                        {a.line.before.trim() ? (
                          <span>{a.line.before.trim()}</span>
                        ) : null}
                        {a.line.name ? <span>{a.line.name}</span> : null}
                        {a.line.after.trim() ? (
                          <span>{a.line.after.trim()}</span>
                        ) : null}
                      </span>
                      <Text as="span" color="supporting">
                        {stamp(a.at)}
                      </Text>
                    </Prose>
                  </ListGroup.Item>
                ))}
              </ListGroup>
              {cursor ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    void client
                      .driveActivity(target, cursor)
                      .then((p) =>
                        setMore({
                          items: [...(more?.items ?? []), ...p.items],
                          cursor: p.cursor,
                        }),
                      )
                  }
                >
                  Older
                </Button>
              ) : null}
            </>
          ) : (
            <EmptyNote>Nothing yet.</EmptyNote>
          )
        }}
      </Load>
    </Prose>
  )
}

/** The workspace's activity (ADR 0053 decision 23), for an owner or admin. */
function ActivitySheet({ onClose }: { onClose: () => void }) {
  return (
    <Sheet
      open
      onClose={onClose}
      title="Activity"
      footer={<Button onClick={onClose}>Done</Button>}
    >
      <Prose>
        <Activity target={null} />
      </Prose>
    </Sheet>
  )
}

/** A file's discussion: new threads attach to the version on screen, so they stay with it when a new one comes. */
export function fileSubject(f: DriveFileDetail): Subject {
  const current = f.versions.find((v) => v.current)
  let anchor: string | undefined
  try {
    anchor = current ? fileAnchor(current.id) : undefined
  } catch {
    // Not a Drive version id (a preview's sample file): the thread is on the file as a whole.
  }
  return {
    kind: 'file',
    id: f.item.id,
    title: f.item.name,
    ...(anchor ? { anchor } : {}),
  }
}

/**
 * Who a share is with, in words: the name Drive gave, else the one the workspace's members and agents list has
 * for that id, else a plain word. An id is never shown.
 */
export function shareLabel(
  s: DriveShareView,
  names?: ReadonlyMap<string, string>,
): string {
  if (s.kind === 'link') return 'Anyone with the link'
  if (s.kind === 'workspace')
    return s.name ? `Everyone in ${s.name}` : 'Another workspace'
  return (
    s.name ??
    (s.ref ? names?.get(s.ref) : undefined) ??
    (s.kind === 'agent' ? 'An agent' : 'Someone')
  )
}

/** The workspace's people and agents by id, as the share sheet's pickers list them, to name who a share is with. */
function useShareNames(): ReadonlyMap<string, string> {
  const members = useResource('members', (c) => c.members())
  const setup = useResource('setup', (c) => c.setup())
  const people = members.status === 'ready' ? members.data.members : null
  const names = new Map((people ?? []).map((m) => [m.id, m.name]))
  if (setup.data?.agent) names.set(setup.data.agent.id, setup.data.agent.name)
  return names
}

function Shares({
  shares,
  onRemove,
}: {
  shares: DriveShareView[]
  onRemove: (s: DriveShareView) => void
}) {
  const names = useShareNames()
  return (
    <ListGroup>
      {shares.map((s) => (
        <ListGroup.Item key={s.id}>
          <Prose>
            <span>
              <span>{shareLabel(s, names)}</span>
              <Text as="span" color="supporting">
                {s.role === 'editor'
                  ? 'Can edit'
                  : s.role === 'upload'
                    ? 'Can upload'
                    : 'Can view'}
                {s.expiresAt ? ` · ${left(s.expiresAt)}` : ''}
              </Text>
            </span>
            <Button size="sm" variant="ghost" onClick={() => onRemove(s)}>
              Remove
            </Button>
          </Prose>
        </ListGroup.Item>
      ))}
    </ListGroup>
  )
}

/**
 * A name edited where it is shown: the stem selected (everything for a folder) so typing replaces it and the
 * extension stays. Enter or leaving the field saves, Escape keeps the old name. A refused save keeps it open.
 */
function NameEdit({
  d,
  icon: I,
  onDone,
}: {
  d: DriveItem
  icon: Icon
  onDone: (name: string | null) => Promise<boolean>
}) {
  const [name, setName] = useState(d.name)
  const input = useRef<HTMLInputElement>(null)
  // Busy while a save is out; done once one landed, so the blur that follows Enter or unmounting saves nothing twice.
  const busy = useRef(false)
  const done = useRef(false)
  useEffect(() => {
    const el = input.current
    if (!el) return
    el.focus()
    const dot = d.kind === 'folder' ? -1 : d.name.lastIndexOf('.')
    el.setSelectionRange(0, dot > 0 ? dot : d.name.length)
  }, [d.kind, d.name])
  const valid = validName(name)
  const finish = async (save: boolean) => {
    if (busy.current || done.current) return
    busy.current = true
    const ok = await onDone(save && valid ? name.trim() : null)
    busy.current = false
    done.current = ok
    if (!ok) input.current?.focus()
  }
  return (
    <span>
      <span data-kind={d.kind}>
        <I size={16} />
      </span>
      <TextField
        ref={input}
        value={name}
        onChange={(e) => setName(e.target.value)}
        maxLength={255}
        aria-label="Name"
        aria-invalid={!valid || undefined}
        autoComplete="off"
        spellCheck={false}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            if (valid) void finish(true)
          } else if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            void finish(false)
          }
        }}
        onBlur={() => void finish(true)}
      />
    </span>
  )
}

/** Where the move picker opens: where the file itself lives (a search result may be in either space), else the page's place. */
export function moveFrom(
  item: DriveItem,
  page: { space: DriveSpaceChoice; folder: string | null },
): { space: DriveSpaceChoice; start: string | null } {
  return {
    space: item.space ?? page.space,
    start: item.folder !== undefined ? item.folder : page.folder,
  }
}

/** Where a file goes: walk the folders of its space and move it to the one shown. */
function MoveSheet({
  item,
  verb = 'Move',
  space,
  start,
  onClose,
  onMove,
}: {
  item: DriveItem
  verb?: 'Move' | 'Copy'
  space: DriveSpaceChoice
  start: string | null
  onClose: () => void
  onMove: (to: string | null, toName: string) => Promise<boolean>
}) {
  const [at, setAt] = useState<string | null>(start)
  const where = at ? { folder: at } : space !== 'workspace' ? { space } : {}
  const r = useResource(driveKey(where), (c) => c.drive(where))
  // Copying a folder: how much it holds, counted by planning the copy. That stores a plan, which changes no file
  // and is swept when it expires; nothing is made until the copy.
  const counted = useResource(
    verb === 'Copy' && item.kind === 'folder'
      ? `drive:copy-count:${item.id}`
      : 'drive:copy-count:none',
    (c) =>
      verb === 'Copy' && item.kind === 'folder'
        ? c.drivePlanCopy(item.id, { space, folder: start })
        : Promise.resolve(null),
  )
  const plan: DriveCopyPlan | null =
    counted.status === 'ready' ? counted.data : null
  const v = r.status === 'ready' ? r.data : null
  const up = v?.path.at(-1)?.id ?? null
  return (
    <Modal
      open
      onClose={onClose}
      title={`${verb} ${item.name}`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            onClick={() => {
              onClose()
              void onMove(at, v?.folder?.name ?? 'Drive')
            }}
          >
            {plan ? `Copy ${plural(plan.count, 'item')} here` : `${verb} here`}
          </Button>
        </>
      }
    >
      <Prose>
        {plan?.left ? (
          <Text as="p">
            {plan.left} {plan.left === 1 ? 'file' : 'files'} still being checked
            won&apos;t be copied.
          </Text>
        ) : null}
        <Prose>
          {at ? (
            <Button size="sm" variant="ghost" onClick={() => setAt(up)}>
              <ChevronLeft />
              Back
            </Button>
          ) : null}
          <Text as="span" color="supporting">
            {v?.folder?.name ?? 'Top of Drive'}
          </Text>
        </Prose>
        <Load r={r} rows={4}>
          {(list) => {
            const folders = list.items.filter((d) => d.kind === 'folder')
            return folders.length ? (
              <ListGroup>
                {folders.map((f) => (
                  <ListGroup.Item key={f.id}>
                    <Prose>
                      <Control
                        variant="ghost"
                        type="button"
                        onClick={() => setAt(f.id)}
                      >
                        <span data-kind="folder">
                          <Folder size={16} />
                        </span>
                        <Text as="span">{f.name}</Text>
                      </Control>
                    </Prose>
                  </ListGroup.Item>
                ))}
              </ListGroup>
            ) : (
              <EmptyNote>No folders in here.</EmptyNote>
            )
          }}
        </Load>
      </Prose>
    </Modal>
  )
}

type ShareTo = 'person' | 'agent' | 'workspace' | 'link' | 'request'
const DAYS = ['1', '7', '30', '90'] as const
/** A file request ends within 30 days. */
const REQUEST_DAYS = ['1', '7', '30'] as const

/**
 * Share one file or folder: with a person, an agent, everyone in the workspace, or anyone holding a link. A
 * file's link opens it; a folder's link only takes uploads into it (a file request).
 */
/** Who answers whether the workspace's links may edit: its owners and admins, as Drive's `setEditLinks` asks, a personal workspace's owner included. */
export function mayAllowEditLinks(role: string | undefined): boolean {
  return role === 'owner' || role === 'admin'
}

// Turning edit links off ends every edit link in the workspace, and turning them back on brings none back, so it is said before it is done.
function EndEditLinksSheet({
  workspace,
  count,
  onDone,
  onClose,
}: {
  workspace: string
  count: number
  onDone: () => void
  onClose: () => void
}) {
  const client = useClient()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const end = async () => {
    setBusy(true)
    setError(null)
    try {
      await client.driveSetEditLinks(false)
      onDone()
      onClose()
    } catch (e) {
      setError(failed(e, 'Turning off edit links'))
      setBusy(false)
    }
  }
  return (
    <Modal
      open
      onClose={onClose}
      title={`Turn off edit links for ${workspace}?`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="danger" disabled={busy} onClick={() => void end()}>
            Turn off
          </Button>
        </>
      }
    >
      <Prose>
        <Text as="p">
          {count === 0
            ? 'No edit links are open.'
            : `Ends ${count} edit ${count === 1 ? 'link' : 'links'}.`}
        </Text>
        {error ? <Text as="p">{error}</Text> : null}
      </Prose>
    </Modal>
  )
}

function ShareSheet({
  item,
  solo,
  workspace,
  editLinks,
  manager,
  onEditLinks,
  onChange,
  onClose,
}: {
  item: DriveItem
  solo: boolean
  workspace: string
  editLinks: boolean
  manager: boolean
  onEditLinks: () => void
  onChange: () => void
  onClose: () => void
}) {
  const client = useClient()
  const isFile = item.kind !== 'folder'
  const detail = useResource(
    isFile ? `drive:file-shares:${item.id}` : `drive:folder-shares:${item.id}`,
    (c) =>
      isFile
        ? c.driveFile(item.id).then((d) => d.shares)
        : c.driveFolderShares(item.id),
  )
  const members = useResource('members', (c) => c.members())
  const setup = useResource('setup', (c) => c.setup())
  // A person is the usual one to share with, as an editor: the sheet opens on them, ready to type a name.
  const [to, setTo] = useState<ShareTo>(
    solo ? (isFile ? 'link' : 'agent') : 'person',
  )
  const [who, setWho] = useState('')
  const [role, setRole] = useState<'viewer' | 'editor'>(
    solo && isFile ? 'viewer' : 'editor',
  )
  const [find, setFind] = useState('')
  const finder = useRef<HTMLInputElement>(null)
  const [days, setDays] = useState<(typeof DAYS)[number]>('7')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [link, setLink] = useState<string | null>(null)
  // Set at once when an owner or admin allows edit links here, before the usage reload lands.
  const [enabled, setAllow] = useState(false)
  const allow = editLinks || enabled
  const [added, setAdded] = useState<DriveShareView[]>([])
  // An invited person has no account yet, so nothing can be shared with them until they join.
  const people =
    members.status === 'ready'
      ? members.data.members
          .filter((m) => !m.invited)
          .map((m) => ({ value: m.id, label: m.name }))
      : null
  const firstAgent = setup.data?.agent
  const choices = to === 'person' ? people : null
  // While the list of people loads, the field is already there to type into; only a list that failed asks for an id.
  const finding =
    to === 'person' &&
    members.status !== 'error' &&
    (people === null || people.length > 0)
  const picked = people?.find((p) => p.value === who)?.label ?? null
  const matches =
    finding && people && find.trim() && find !== picked
      ? matchPeople(people, find).slice(0, 5)
      : []
  useEffect(() => {
    if (finding) finder.current?.focus()
  }, [finding])
  const pick = (p: { value: string; label: string }) => {
    setWho(p.value)
    setFind(p.label)
  }
  const [note, setNote] = useState('')
  const grantee: DriveGranteeInput | null =
    to === 'request'
      ? null
      : to === 'workspace'
        ? { kind: 'workspace' }
        : to === 'link'
          ? { kind: 'link', days: Number(days) }
          : who.trim()
            ? { kind: to, id: who.trim() }
            : null
  // A link that would edit, in a workspace whose links may not: the workspace has to allow it first.
  const blocked = to === 'link' && role === 'editor' && !allow
  const ready = !blocked && (to === 'request' || grantee !== null)
  const known = detail.status === 'ready' ? detail.data : []
  const shares = [
    ...known,
    ...added.filter((x) => !known.some((k) => k.id === x.id)),
  ]
  const share = async () => {
    if (!ready || busy) return
    setBusy(true)
    setError(null)
    try {
      const r = grantee
        ? await client.driveShare(item.id, grantee, role)
        : await client.driveRequestFiles(item.id, {
            days: Number(days),
            ...(note.trim() ? { note: note.trim() } : {}),
          })
      setAdded((a) => [...a, r.share])
      setLink(r.linkUrl)
      setWho('')
      setFind('')
      setNote('')
      onChange()
    } catch (e) {
      setError(failed(e, 'Sharing'))
    }
    setBusy(false)
  }
  const options: { value: ShareTo; label: string }[] = [
    ...(solo
      ? []
      : [
          { value: 'workspace' as const, label: 'Workspace' },
          { value: 'person' as const, label: 'Person' },
        ]),
    { value: 'agent', label: 'Agent' },
    isFile
      ? { value: 'link', label: 'Link' }
      : { value: 'request', label: 'Upload link' },
  ]
  return (
    <Modal
      open
      onClose={onClose}
      title={`Share ${item.name}`}
      footer={
        <>
          <Button onClick={onClose}>Done</Button>
          <Button
            variant="primary"
            disabled={!ready || busy}
            onClick={() => void share()}
          >
            Share
          </Button>
        </>
      }
    >
      <Prose>
        <Segmented
          label="Share with"
          value={to}
          onChange={(v) => {
            setTo(v)
            setWho('')
            setFind('')
            setLink(null)
            if (v === 'link') setRole('viewer')
            if (v === 'request' && days === '90') setDays('30')
          }}
          options={options}
        />
        {finding ? (
          <Prose>
            <Prose>
              <TextField
                ref={finder}
                value={find}
                onChange={(e) => {
                  setFind(e.target.value)
                  if (who) setWho('')
                }}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || !matches[0]) return
                  e.preventDefault()
                  pick(matches[0])
                }}
                aria-label="Find a person"
                placeholder="Name"
                autoComplete="off"
                spellCheck={false}
              />
              {people ? (
                <FilterMenu
                  label="Person"
                  value={who}
                  onChange={(v) =>
                    v
                      ? pick(people.find((p) => p.value === v)!)
                      : (setWho(''), setFind(''))
                  }
                  options={[{ value: '', label: 'Choose a person' }, ...people]}
                />
              ) : null}
            </Prose>
            {matches.length ? (
              <div role="listbox" aria-label="People">
                <Prose>
                  {matches.map((p, i) => (
                    <Control
                      variant="ghost"
                      key={p.value}
                      type="button"
                      role="option"
                      aria-selected={i === 0}
                      onClick={() => pick(p)}
                    >
                      {p.label}
                    </Control>
                  ))}
                </Prose>
              </div>
            ) : null}
          </Prose>
        ) : to === 'agent' && firstAgent ? (
          <Prose>
            <Control
              variant="ghost"
              type="button"
              aria-pressed={who === firstAgent.id}
              onClick={() => setWho(who === firstAgent.id ? '' : firstAgent.id)}
            >
              <Orb agent={firstAgent} size={20} />
              {firstAgent.name}
            </Control>
            <TextField
              aria-label="Agent ID"
              placeholder="Enter an agent ID"
              value={who}
              onChange={(e) => setWho(e.target.value)}
            />
          </Prose>
        ) : to === 'person' || to === 'agent' ? (
          choices && choices.length ? (
            <FilterMenu
              label={to === 'person' ? 'Person' : 'Agent'}
              value={who}
              onChange={setWho}
              options={[
                {
                  value: '',
                  label:
                    to === 'person' ? 'Choose a person' : 'Choose an agent',
                },
                ...choices,
              ]}
            />
          ) : (
            <label>
              <Text as="span" color="supporting">
                {to === 'person' ? 'Person id' : 'Agent id'}
              </Text>
              <TextField
                value={who}
                onChange={(e) => setWho(e.target.value)}
                placeholder={to === 'agent' ? 'agt_' : ''}
                autoComplete="off"
              />
            </label>
          )
        ) : null}
        {to === 'link' ? (
          // An edit link (ADR 0053 decision 24) lasts a week at most.
          <Segmented
            label="Access"
            value={role}
            onChange={(v) => {
              setRole(v)
              if (v === 'editor' && Number(days) > 7) setDays('7')
            }}
            options={[
              { value: 'viewer', label: 'Can view' },
              { value: 'editor', label: 'Can edit' },
            ]}
          />
        ) : null}
        {blocked ? (
          // Whether links may allow editing at all is the workspace's choice, so it is asked about the workspace, by name.
          manager ? (
            <Prose>
              <span>Allow edit links in {workspace}?</span>
              <Button
                size="sm"
                disabled={busy}
                onClick={() => {
                  setError(null)
                  setBusy(true)
                  client.driveSetEditLinks(true).then(
                    () => {
                      setAllow(true)
                      setBusy(false)
                      onEditLinks()
                    },
                    (err: unknown) => {
                      setBusy(false)
                      setError(failed(err, 'Allowing edit links'))
                    },
                  )
                }}
              >
                Allow
              </Button>
            </Prose>
          ) : (
            <Text as="p">Ask an owner to allow edit links.</Text>
          )
        ) : null}
        {to === 'link' || to === 'request' ? (
          <Segmented
            label="Link lasts"
            value={days}
            onChange={setDays}
            options={(to === 'request'
              ? REQUEST_DAYS
              : to === 'link' && role === 'editor'
                ? DAYS.filter((d) => Number(d) <= 7)
                : DAYS
            ).map((d) => ({
              value: d,
              label: d === '1' ? '1 day' : `${d} days`,
            }))}
          />
        ) : (
          <Segmented
            label="Access"
            value={role}
            onChange={setRole}
            options={[
              { value: 'viewer', label: 'Can view' },
              { value: 'editor', label: 'Can edit' },
            ]}
          />
        )}
        {to === 'request' ? (
          <label>
            <Text as="span" color="supporting">
              Note
            </Text>
            <TextField
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={200}
              autoComplete="off"
            />
          </label>
        ) : null}
        {link ? (
          <Prose>
            <Text as="span" color="supporting">
              Copy it now. It is not shown again.
            </Text>
            <Prose>
              <TextField
                readOnly
                value={link}
                aria-label="Link"
                onFocus={(e) => e.currentTarget.select()}
              />
              <Button onClick={() => void navigator.clipboard?.writeText(link)}>
                <Copy />
                Copy
              </Button>
            </Prose>
          </Prose>
        ) : null}
        {error ? (
          <Text as="p" role="alert">
            {error}
          </Text>
        ) : null}
        {shares.length ? (
          <Prose>
            <Text as="h3" variant="heading-xs">
              Shared with
            </Text>
            <Shares
              shares={shares}
              onRemove={async (s) => {
                setError(null)
                try {
                  await client.driveUnshare(s.id)
                  setAdded((a) => a.filter((x) => x.id !== s.id))
                  detail.reload()
                  onChange()
                } catch (e) {
                  setError(failed(e, 'Removing access'))
                }
              }}
            />
          </Prose>
        ) : null}
      </Prose>
    </Modal>
  )
}

function Author({ d }: { d: DriveItem }) {
  const setup = useResource('setup', (c) => c.setup())
  const agent =
    d.by.kind === 'agent' && setup.data?.agent?.name === d.by.name
      ? setup.data?.agent
      : undefined
  return (
    <span>
      {d.by.kind === 'user' ? (
        d.by.name ? (
          <Avatar actor={{ type: 'user', name: d.by.name }} size={20} />
        ) : (
          <span>
            <Person size={12} />
          </span>
        )
      ) : agent ? (
        <Orb agent={agent} size={20} />
      ) : d.by.kind === 'agent' ? (
        <span>
          <Bot size={12} />
        </span>
      ) : d.by.kind === 'link' ? (
        <span>
          <Upload size={12} />
        </span>
      ) : (
        <BrandLogo brand={d.app} size={20} />
      )}
      <Text as="span" color="supporting">
        {authorOf(d)}
      </Text>
    </span>
  )
}
