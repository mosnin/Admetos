import { Fragment, type ReactNode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import {
  Button,
  Field,
  InlineLink,
  Input,
  ListGroup,
  ProgressiveBlur,
  SegmentedControl,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Text,
  TextArea,
} from '@orbit/core'
import { OrbitThemeProvider } from '@apollo/src/app/providers'
import { AppShell } from '@apollo/src/components/AppShell'
import HomePage from '@apollo/src/app/page'
import { PageHeader } from '@apollo/src/components/docs/PageHeader'
import { Section, Prose } from '@apollo/src/components/docs/Section'
import '@orbit/core/effects.css'

const root = document.getElementById('site')!
const main = root.querySelector('main')!
const kind = document.body.dataset.page
const heading = main.querySelector('header')!
const nodes = Array.from(main.children).filter((el) => el !== heading)
function text(el: Node | null) {
  return el?.textContent?.trim() ?? ''
}
function url(el: Element) {
  return el.getAttribute('href')!
}

const topics = {
  general: 'General inquiry',
  product: 'Product question',
  research: 'Research',
  application: 'List my application',
  partnership: 'Partnership',
  investors: 'Investors',
  careers: 'Careers',
}
function Contact() {
  const initial = new URLSearchParams(location.search).get('topic') ?? ''
  const [topic, setTopic] = useState(
    Object.hasOwn(topics, initial) ? initial : 'general',
  )
  const [opened, showFallback] = useState(false)
  return (
    <Section
      title="Draft an email"
      description="Review your message in your email app before sending."
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          const fields = new FormData(event.currentTarget)
          const sender = [fields.get('name'), fields.get('company')]
            .filter(Boolean)
            .join(', ')
          const body = String(fields.get('message')).trim() + '\n\n' + sender
          showFallback(true)
          location.href =
            'mailto:hello@admetos.org?subject=' +
            encodeURIComponent(topics[topic as keyof typeof topics]) +
            '&body=' +
            encodeURIComponent(body)
        }}
      >
        <Prose>
          <Select value={topic} onValueChange={setTopic}>
            <Field label="Topic">
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
            </Field>
            <SelectContent>
              {Object.entries(topics).map(([id, name]) => (
                <SelectItem key={id} value={id}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Field label="Name">
            <Input name="name" maxLength={90} autoComplete="name" required />
          </Field>
          <Field label="Company (optional)">
            <Input name="company" maxLength={100} autoComplete="organization" />
          </Field>
          <Field label="Message">
            <TextArea name="message" required maxLength={1200} rows={5} />
          </Field>
          <Button type="submit">Open email app</Button>
          {opened && (
            <Text role="status">
              If no email app opens, write to hello@admetos.org.
            </Text>
          )}
        </Prose>
      </form>
    </Section>
  )
}

function Configuration({ code }: { code: string }) {
  const [status, show] = useState('')
  return (
    <Prose>
      <Text as="p" monospace>
        {code}
      </Text>
      <Button
        variant="secondary"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(code)
            show('Copied to clipboard.')
          } catch {
            show('Select the configuration and copy it manually.')
          }
        }}
      >
        Copy configuration
      </Button>
      {status && <Text role="status">{status}</Text>}
    </Prose>
  )
}

function Clients({ section }: { section: Element }) {
  const [client, select] = useState('Claude')
  return (
    <Section
      title={text(section.querySelector('h2'))}
      description={text(section.querySelector('p'))}
    >
      <SegmentedControl
        options={['Claude', 'Codex', 'Grok'].map((value) => ({
          value,
          label: value,
        }))}
        value={client}
        onChange={select}
      />
      {Array.from(section.querySelectorAll('section')).map((product) => {
        const heading = text(product.querySelector('h3'))
        const code = text(
          product.querySelector('[data-client="' + client + '"]'),
        )
        return (
          <Section key={heading} title={heading}>
            <Configuration key={code} code={code} />
            <InlineLink href={url(product.querySelector('a')!)}>
              Review access
            </InlineLink>
          </Section>
        )
      })}
    </Section>
  )
}

function inline(node: Node): ReactNode {
  return Array.from(node.childNodes).map((child, i) => {
    if (!(child instanceof Element)) return child.textContent
    if (child.localName === 'a')
      return (
        <InlineLink key={i} href={url(child)}>
          {inline(child)}
        </InlineLink>
      )
    if (child.localName === 'strong')
      return <strong key={i}>{inline(child)}</strong>
    if (child.localName === 'code')
      return (
        <Text key={i} as="span" monospace>
          {text(child)}
        </Text>
      )
    return <Fragment key={i}>{inline(child)}</Fragment>
  })
}

function list(el: Element, query = '') {
  const items = Array.from(el.children).filter((item) =>
    text(item).toLowerCase().includes(query),
  )
  if (!items.length) return null
  return (
    <ListGroup>
      {items.map((item, i) => {
        const paragraph = item.querySelector(':scope>p')
        return (
          <ListGroup.Item key={i}>
            {paragraph ? (
              <Prose>
                <InlineLink href={url(item.querySelector('a')!)}>
                  {text(item.querySelector('a'))}
                </InlineLink>
                <Text color="supporting">{inline(paragraph)}</Text>
              </Prose>
            ) : (
              <Text>
                {el.localName === 'ol' ? String(i + 1) + '. ' : ''}
                {inline(item)}
              </Text>
            )}
          </ListGroup.Item>
        )
      })}
    </ListGroup>
  )
}

function content(el: Element, query = ''): ReactNode {
  if (el.matches('[data-clients]')) return <Clients section={el} />
  if (el.localName === 'section') {
    const items = list(el.querySelector('ul')!, query)
    if (!items) return null
    return (
      <div id={el.id || undefined}>
        <Section
          title={text(el.querySelector('h2'))}
          description={text(el.querySelector(':scope>p'))}
        >
          {items}
        </Section>
      </div>
    )
  }
  if (el.matches('a[data-action]'))
    return (
      <Button
        asChild
        variant={
          el.getAttribute('data-action') === 'secondary'
            ? 'secondary'
            : 'default'
        }
      >
        <a href={url(el)}>{text(el)}</a>
      </Button>
    )
  if (el.localName === 'a')
    return <InlineLink href={url(el)}>{text(el)}</InlineLink>
  if (el.localName === 'article')
    return (
      <Prose>
        {Array.from(el.children).map((p, i) => (
          <Fragment key={i}>{content(p)}</Fragment>
        ))}
      </Prose>
    )
  if (el.matches('ul,ol')) return list(el)
  if (el.localName === 'h2')
    return (
      <Text as="h2" id={el.id} variant="heading-xs">
        {text(el)}
      </Text>
    )
  if (el.localName === 'pre')
    return (
      <Text as="p" monospace>
        {el.textContent}
      </Text>
    )
  if (el.localName === 'table') {
    const titles = Array.from(el.querySelectorAll('thead th')).map(text)
    return (
      <ListGroup>
        {Array.from(el.querySelectorAll('tbody tr')).map((row, i) => (
          <ListGroup.Item key={i}>
            <Prose>
              {Array.from(row.children).map((cell, j) => (
                <Text key={j}>
                  <strong>{titles[j]} </strong>
                  {inline(cell)}
                </Text>
              ))}
            </Prose>
          </ListGroup.Item>
        ))}
      </ListGroup>
    )
  }
  return <Text as="p">{inline(el)}</Text>
}

function Page() {
  const [search, update] = useState('')
  const q = search.trim().toLowerCase()
  const results = nodes.map((node) => content(node, q))
  useEffect(() => {
    function locate() {
      if (location.hash)
        document.getElementById(location.hash.slice(1))?.scrollIntoView()
    }
    locate()
    addEventListener('hashchange', locate)
    return () => removeEventListener('hashchange', locate)
  }, [])
  return (
    <>
      <PageHeader
        eyebrow={text(heading.querySelector('small'))}
        title={text(heading.querySelector('h1'))}
        description={text(heading.querySelector('p'))}
      />
      <Prose>
        {kind === 'directory' && (
          <Input
            type="search"
            value={search}
            onChange={(event) => update(event.target.value)}
            aria-label="Search products"
            placeholder="Search products"
          />
        )}
        {kind === 'directory' &&
          q &&
          !nodes.some(
            (node, i) => node.localName === 'section' && results[i],
          ) && <Text role="status">No matching products</Text>}
        {results.map((item, i) => (
          <Fragment key={i}>{item}</Fragment>
        ))}
        {kind === 'contact' && <Contact />}
      </Prose>
    </>
  )
}

// Commit before the browser releases the initial paint of the fallback document.
flushSync(() =>
  createRoot(root).render(
    <OrbitThemeProvider>
      <AppShell>{kind === 'home' ? <HomePage /> : <Page />}</AppShell>
      <ProgressiveBlur />
    </OrbitThemeProvider>,
  ),
)
