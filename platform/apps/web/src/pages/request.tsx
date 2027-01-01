import { Prose } from '@apollo/src/components/docs/Section'
import { Text, ListGroup } from '@orbit/core'
import { Screen, Standalone } from '../../../../apollo/screen'
// Screen: a file request's link (/r/<token>, ADR 0053 decision 18). Whoever holds it, signed in or not, sees
// the folder's name and the maker's note, drops files in, and sees what they sent. Nothing else in the
// folder is shown, because Drive tells the holder nothing else. Uploads go through the same resumable
// client as the Drive page, with the request's own routes. An edit link (ADR 0053 decision 24) opens here too:
// its heading is the file's name, and what is sent becomes the file's new version.
import { useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router'
import { ClientError } from '../client/port'
import { Upload, Folder } from '@orbit/core/icons'
import { BrandLogo } from '../components/brand-logo'
import { Section, TickMeter } from '../components/data'
import { Load } from '../components/load'
import { Button, Empty, ERROR_COPY } from '../components/ui'
import { useClient, useResource } from '../lib/data'
import { bytes } from '../lib/format'
import { uploadToRequest } from '../lib/upload'

interface Row {
  key: string
  file: File
  sent: number
  state: 'sending' | 'sent' | 'blocked' | 'failed'
  error?: string
  handle?: string
}

const failure = (e: unknown) =>
  e instanceof ClientError && e.code === 'not_found'
    ? 'This link no longer works.'
    : e instanceof ClientError && e.code === 'full'
      ? 'This link takes no more files.'
      : e instanceof ClientError && e.code === 'too_large'
        ? ERROR_COPY.too_large
        : 'This file did not send. Try again.'

export function RequestPage() {
  const token = useParams().token ?? ''
  const client = useClient()
  const request = useResource(`request:${token}`, (c) => c.fileRequest(token))
  const [rows, setRows] = useState<Row[]>([])
  const [dragging, setDragging] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const folder = request.status === 'ready' ? request.data.folder : null
  useEffect(() => {
    document.title = folder ? `${folder} · Admetos` : 'Admetos'
  }, [folder])

  const patch = (key: string, p: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)))
  const run = (row: Row) => {
    patch(row.key, { state: 'sending', error: undefined })
    uploadToRequest(client, token, row.file, {
      handle: row.handle,
      onHandle: (handle) => patch(row.key, { handle }),
      onProgress: (sent) => patch(row.key, { sent }),
    }).then(
      (r) =>
        patch(row.key, {
          state: r.blocked ? 'blocked' : 'sent',
          sent: row.file.size,
        }),
      (e: unknown) => {
        // A handle Drive no longer knows cannot resume: the next try begins again.
        const gone =
          e instanceof ClientError &&
          (e.code === 'not_found' || e.code === 'conflict')
        patch(row.key, {
          state: 'failed',
          error: failure(e),
          ...(gone ? { handle: undefined } : {}),
        })
      },
    )
  }
  const add = (list: FileList | null) => {
    if (!list?.length) return
    const fresh = [...list].map((file, i): Row => ({
      key: `${Date.now()}-${i}-${file.name}`,
      file,
      sent: 0,
      state: 'sending',
    }))
    setRows((rs) => [...rs, ...fresh])
    for (const row of fresh) run(row)
  }

  return (
    <Screen>
      <Standalone>
        <main
          onDragOver={(e) => {
            if (!folder || !e.dataTransfer.types.includes('Files')) return
            e.preventDefault()
            setDragging(true)
          }}
          onDragLeave={(e) =>
            e.currentTarget === e.target && setDragging(false)
          }
          onDrop={(e) => {
            if (!folder) return
            e.preventDefault()
            setDragging(false)
            add(e.dataTransfer.files)
          }}
        >
          <header>
            <BrandLogo brand="admetos" size={28} /> Admetos Drive
          </header>
          {request.status === 'error' && request.error.code === 'not_found' ? (
            <Empty title="This link no longer works" />
          ) : (
            <Load r={request} rows={3}>
              {(r) => (
                <>
                  <Prose>
                    <Text as="span" color="supporting">
                      <Folder size={15} />
                      {r.edit ? 'New version' : 'File request'}
                    </Text>
                    <Text as="h1" variant="heading-s">
                      {r.folder}
                    </Text>
                    {r.note ? <Text as="p">{r.note}</Text> : null}
                  </Prose>
                  <div data-active={dragging || undefined}>
                    <Prose>
                      <Upload size={27} />
                      <Button
                        variant="primary"
                        onClick={() => picker.current?.click()}
                      >
                        {r.edit ? 'Choose a new version' : 'Choose files'}
                      </Button>
                      <Text as="span" color="supporting">
                        {dragging ? 'Drop to send' : 'or drop them here'}
                      </Text>
                      <Text as="p">
                        {r.edit
                          ? 'Uploading replaces the current version of this file.'
                          : 'Your files will send immediately. This link only lets you upload.'}
                      </Text>
                      <input
                        ref={picker}
                        type="file"
                        multiple={!r.edit}
                        hidden
                        onChange={(e) => (
                          add(e.currentTarget.files),
                          (e.currentTarget.value = '')
                        )}
                      />
                    </Prose>
                  </div>
                  {rows.length ? (
                    <Section
                      title="Transfers"
                      meta={
                        rows.filter((row) => row.state === 'sent').length +
                        ' of ' +
                        rows.length +
                        ' sent'
                      }
                    >
                      <ListGroup>
                        {rows.map((row) => (
                          <ListGroup.Item key={row.key}>
                            <Prose>
                              <span>
                                <span>{row.file.name}</span>
                                <Text
                                  as="span"
                                  color="error"
                                  role={
                                    row.state === 'failed' ||
                                    row.state === 'blocked'
                                      ? 'alert'
                                      : row.state === 'sent'
                                        ? 'status'
                                        : undefined
                                  }
                                >
                                  {row.state === 'failed'
                                    ? row.error
                                    : row.state === 'blocked'
                                      ? 'Refused by the virus scan'
                                      : row.state === 'sent'
                                        ? `Sent · ${bytes(row.file.size) || '0 B'}`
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
                                <Button size="sm" onClick={() => run(row)}>
                                  Retry
                                </Button>
                              ) : null}
                            </Prose>
                          </ListGroup.Item>
                        ))}
                      </ListGroup>
                    </Section>
                  ) : null}
                </>
              )}
            </Load>
          )}
        </main>
      </Standalone>
    </Screen>
  )
}
