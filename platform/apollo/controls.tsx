import { type ReactNode, Fragment, createElement } from 'react'
import { Prose } from '@apollo/src/components/docs/Section'
import { RadioGroup, RadioGroupItem } from '@orbit/ui/components/ui/radio-group'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@orbit/ui/components/ui/accordion'
import {
  Table,
  TableHeader,
  TableHead,
  TableRow,
  TableBody,
  TableCell,
} from '@orbit/core/ui/table'
import { TextField } from '@orbit/core/screens/text-field-clean'
import { useState } from 'react'
import {
  Button,
  Field,
  InlineLink,
  Input,
  ListGroup,
  Text,
  TextArea,
  Progress,
} from '@orbit/core'
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
} from '@orbit/ui/components/ui/input-otp'
import { Checkbox } from '@orbit/core/screens/checkbox-clean'
import { Select } from '@orbit/core/screens/select-clean'
import { Avatar } from '@orbit/core/screens/avatar-clean'
import { Badge } from '@orbit/core/screens/badge-clean'
import { SegmentedControl } from '@orbit/core/screens/segmented-control-clean'
import { go } from './screen'

export function label(element: Element | null) {
  return element?.textContent?.trim().replace(/\s+/g, ' ') ?? ''
}

const aliases: Record<string, string> = {
  maxlength: 'maxLength',
  minlength: 'minLength',
  autocomplete: 'autoComplete',
  autofocus: 'autoFocus',
  inputmode: 'inputMode',
  autocapitalize: 'autoCapitalize',
  spellcheck: 'spellCheck',
  tabindex: 'tabIndex',
  readonly: 'readOnly',
  for: 'htmlFor',
  colspan: 'colSpan',
  rowspan: 'rowSpan',
  enctype: 'encType',
  formaction: 'formAction',
  formmethod: 'formMethod',
  novalidate: 'noValidate',
  formnovalidate: 'formNoValidate',
}
function props(el: Element) {
  const attrs: Record<string, string | boolean> = {}
  for (const { name, value } of el.attributes) {
    if (
      name === 'style' ||
      name === 'class' ||
      name.startsWith('on') ||
      name === 'selected' ||
      name === 'value' ||
      name === 'checked'
    )
      continue
    attrs[aliases[name] ?? name] = [
      'required',
      'autofocus',
      'readonly',
      'disabled',
      'multiple',
      'hidden',
      'open',
      'novalidate',
      'formnovalidate',
    ].includes(name)
      ? true
      : value
  }
  return attrs
}

// Accounts owns server-rendered forms, including the redirect and consent fields.
// Pass control semantics through without carrying over styles or event attributes.
function input(el: HTMLInputElement | HTMLTextAreaElement) {
  const attrs = props(el)
  if (el instanceof HTMLTextAreaElement)
    return <TextArea {...attrs} defaultValue={el.value} />
  if (el.type === 'hidden')
    return <input {...attrs} type="hidden" defaultValue={el.value} />
  if (el.type === 'checkbox')
    return <Checkbox {...attrs} value={el.value} defaultChecked={el.checked} />
  if (['radio', 'color', 'file'].includes(el.type)) {
    return (
      <input
        {...attrs}
        defaultValue={el.type === 'file' ? undefined : el.value}
        defaultChecked={el.checked}
      />
    )
  }
  const text = label(el.labels?.[0] ?? null)
  const field =
    el.autocomplete === 'one-time-code' && el.maxLength === 6 ? (
      <InputOTP
        {...attrs}
        id={el.id}
        name={el.name}
        maxLength={6}
        pattern={el.pattern}
        autoComplete="one-time-code"
        defaultValue={el.value}
      >
        <InputOTPGroup>
          {Array.from({ length: 6 }, (_, i) => (
            <InputOTPSlot key={i} index={i} />
          ))}
        </InputOTPGroup>
      </InputOTP>
    ) : (
      <Input
        {...attrs}
        id={el.id || undefined}
        name={el.name}
        defaultValue={el.value}
      />
    )
  return text && !el.closest('label') ? (
    <Field label={text}>{field}</Field>
  ) : (
    field
  )
}

function Choices({
  group,
  radios,
}: {
  group: HTMLFieldSetElement
  radios: HTMLInputElement[]
}) {
  const [value, choose] = useState(radios.find((item) => item.checked)?.value)
  const title = label(group.querySelector('legend'))
  const scopes = group.nextElementSibling
  return (
    <Prose>
      <Text>{title}</Text>
      <RadioGroup
        name={radios[0].name}
        value={value}
        onValueChange={choose}
        aria-label={title}
        required={radios.some((r) => r.required)}
      >
        {radios.map((item) => {
          const container = item.closest('label')
          const name = label(
            container?.querySelector('.ui-row-title') ?? container,
          )
          const hint = label(container?.querySelector('.ui-row-meta') ?? null)
          return (
            <label key={item.value}>
              <RadioGroupItem
                value={item.value}
                id={item.id || undefined}
                disabled={item.disabled}
                aria-label={name}
              />
              <Text as="span">{name}</Text>
              {hint && (
                <Text as="span" color="supporting">
                  {' '}
                  {hint}
                </Text>
              )}
            </label>
          )
        })}
      </RadioGroup>
      {value === 'custom' && scopes?.id === 'custom-scopes' && parts(scopes)}
    </Prose>
  )
}

function disclosure(el: HTMLDetailsElement) {
  const summary = el.querySelector('summary')
  if (!summary) return parts(el)
  const content = Array.from(el.childNodes).filter((child) => child !== summary)
  const expanded =
    el.open ||
    !!(
      location.hash &&
      el.contains(document.getElementById(location.hash.slice(1)))
    )
  return (
    <Accordion
      id={el.id || undefined}
      type="single"
      collapsible
      defaultValue={expanded ? 'open' : undefined}
    >
      <AccordionItem value="open">
        <AccordionTrigger
          aria-label={summary.getAttribute('aria-label') ?? undefined}
        >
          {label(summary)}
        </AccordionTrigger>
        <AccordionContent>
          <Prose>
            {content.map((node, index) => (
              <Fragment key={index}>{control(node)}</Fragment>
            ))}
          </Prose>
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  )
}

export function parts(element: Node): ReactNode {
  return Array.from(element.childNodes).map((child, index) => (
    <Fragment key={index}>{control(child)}</Fragment>
  ))
}

export function control(node: Node): ReactNode {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent
  if (!(node instanceof HTMLElement)) return null
  const el = node
  const tag = el.localName
  if (
    el.matches(
      'script,style,template,link,.bar,.skip,.catalog-filters,.product-results,.product-go,.ui-chev,.identity,.ui-fig svg,.ac-top .ac-brand,.chk-box,.ui-vh .mark',
    )
  )
    return null
  if (el.matches('.ac-steps'))
    return (
      <Progress
        label={el.getAttribute('aria-label') ?? 'Progress'}
        max={Number(el.getAttribute('aria-valuemax'))}
        value={Number(el.getAttribute('aria-valuenow'))}
      />
    )
  if (el.id === 'custom-scopes') return null
  if (el instanceof HTMLDetailsElement) return disclosure(el)
  if (el instanceof HTMLFieldSetElement) {
    const radios = Array.from(
      el.querySelectorAll<HTMLInputElement>('input[type=radio]'),
    )
    if (radios.length) return <Choices group={el} radios={radios} />
  }
  if (el.matches('.ui-copy')) {
    const content = el.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      'input,textarea',
    )
    if (content)
      return (
        <TextField
          id={content.id}
          label={label(el.querySelector('label'))}
          value={content.value}
          readOnly
          copyable
          spellCheck={false}
          autoComplete="off"
        />
      )
  }
  if (el.matches('.ac-person')) {
    const detail = el.querySelector('small')
    const name = el.lastElementChild?.firstChild?.textContent?.trim() || ''
    return (
      <Prose>
        <Avatar name={name} />
        <Text>{name}</Text>
        {detail && <Text color="supporting">{label(detail)}</Text>}
      </Prose>
    )
  }
  if (el.dataset.agentAvatar)
    return (
      <Avatar
        name={el.dataset.agentAvatar}
        kind="agent"
        seed={el.dataset.color}
      />
    )
  if (el.matches('.cf-turnstile,.human-check'))
    return (
      <div
        ref={(place) => {
          if (place && !place.contains(el)) place.append(el)
        }}
      />
    )
  if (el instanceof HTMLLabelElement) {
    const check = el.querySelector<HTMLInputElement>('input[type="checkbox"]')
    if (check && !el.querySelector('a,button'))
      return (
        <Checkbox
          {...props(check)}
          value={check.value}
          defaultChecked={check.checked}
          label={label(el.querySelector('.ui-row-title') ?? el)}
          description={label(el.querySelector('.ui-row-meta')) || undefined}
        />
      )
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)
    return input(el)
  if (
    el instanceof HTMLLabelElement &&
    el.control instanceof HTMLInputElement &&
    el.htmlFor &&
    !el.contains(el.control) &&
    !['checkbox', 'radio', 'file', 'color'].includes(el.control.type)
  )
    return null
  const attrs = props(el)
  const body = parts(el)
  if (tag === 'table') return <Table {...attrs}>{body}</Table>
  if (tag === 'thead') return <TableHeader {...attrs}>{body}</TableHeader>
  if (tag === 'tbody') return <TableBody {...attrs}>{body}</TableBody>
  if (tag === 'tr') return <TableRow {...attrs}>{body}</TableRow>
  if (tag === 'th') return <TableHead {...attrs}>{body}</TableHead>
  if (tag === 'td') return <TableCell {...attrs}>{body}</TableCell>
  if (el instanceof HTMLButtonElement) {
    return (
      <Button
        {...attrs}
        type={el.type}
        value={el.value}
        variant={
          el.hasAttribute('data-destructive')
            ? 'destructive'
            : (el.name === 'accept' && el.value === 'false') ||
                el.type !== 'submit' ||
                el.form?.getAttribute('action') === '/login/resend'
              ? 'secondary'
              : 'default'
        }
      >
        {body}
      </Button>
    )
  }
  if (el instanceof HTMLAnchorElement) {
    const href = el.getAttribute('href') ?? ''
    if (el.matches('.ui-primary,.ui-btn,[data-primary],.ui-vh-action a'))
      return (
        <Button asChild>
          <a {...attrs} href={href}>
            {body}
          </a>
        </Button>
      )
    return (
      <InlineLink {...attrs} href={href}>
        {body}
      </InlineLink>
    )
  }
  if (el instanceof HTMLSelectElement)
    return (
      <Select
        id={el.id || undefined}
        name={el.name}
        defaultValue={el.value}
        required={el.required}
        disabled={el.disabled}
        aria-label={
          el.getAttribute('aria-label') || label(el.labels?.[0] ?? null)
        }
        options={Array.from(el.options).map((option) => ({
          value: option.value,
          label: option.text,
          disabled: option.disabled,
        }))}
      />
    )
  if (el instanceof HTMLOptionElement)
    return (
      <option {...attrs} value={el.value}>
        {label(el)}
      </option>
    )
  if (el.matches('.ui-seg')) {
    const items = Array.from(el.children)
    return (
      <SegmentedControl
        aria-label={el.getAttribute('aria-label') ?? 'Filter'}
        options={items.map((a) => ({
          label: label(a),
          value: a.getAttribute('href') ?? location.href,
        }))}
        value={location.href}
        onChange={go}
      />
    )
  }
  if (el.matches('.ui-tabs,.ui-segmented')) {
    const links = Array.from(el.querySelectorAll('a'))
    if (links.length)
      return (
        <SegmentedControl
          aria-label={el.getAttribute('aria-label') ?? 'Sections'}
          options={links.map((a) => ({ label: label(a), value: a.href }))}
          value={
            (links.find((a) => a.hasAttribute('aria-current')) ?? links[0]).href
          }
          onChange={go}
        />
      )
  }
  if (el.matches('.ui-state')) {
    const tone = el.dataset.tone
    return (
      <Badge
        tone={
          tone === 'good'
            ? 'success'
            : tone === 'warn'
              ? 'warning'
              : tone === 'bad'
                ? 'danger'
                : tone === 'accent'
                  ? 'info'
                  : 'neutral'
        }
      >
        {body}
      </Badge>
    )
  }
  if (
    el.matches('ul,ol') &&
    el.id !== 'activity' &&
    el.querySelector(':scope>li') &&
    !el.querySelector(':scope>li[id],:scope>li[data-id]')
  ) {
    return (
      <ListGroup>
        {Array.from(el.children).map((item, index) => (
          <ListGroup.Item key={index}>
            <Prose>{parts(item)}</Prose>
          </ListGroup.Item>
        ))}
      </ListGroup>
    )
  }
  if (el.matches('h1,h2,h3,h4'))
    return (
      <Text
        as={tag === 'h1' ? 'h1' : tag === 'h2' ? 'h2' : 'h3'}
        id={el.id || undefined}
        variant={
          tag === 'h1'
            ? 'heading-s'
            : tag === 'h2'
              ? 'heading-xs'
              : 'heading-xxs'
        }
      >
        {body}
      </Text>
    )
  if (el.matches('.ui-vs,.ui-row-meta,small,figcaption'))
    return (
      <Text as="span" color="supporting">
        {body}
      </Text>
    )
  if (
    tag === 'p' &&
    !el.querySelector('input,select,button,textarea,form,label,details')
  ) {
    return (
      <Text {...attrs} as="p">
        {body}
      </Text>
    )
  }
  if (tag === 'form')
    return (
      <form {...attrs}>
        <Prose>{body}</Prose>
      </form>
    )
  if (
    el.matches(
      'div,section,article,header,footer,main,fieldset,p,.ui-row-main,.ui-row-act,.ui-field',
    )
  ) {
    const group = <Prose>{body}</Prose>
    return Object.keys(attrs).length
      ? createElement(tag === 'span' || tag === 'p' ? 'div' : tag, attrs, group)
      : group
  }
  if (tag === 'br' && el.previousElementSibling instanceof HTMLLabelElement)
    return null
  if (['br', 'input', 'img', 'hr', 'source', 'wbr', 'col'].includes(tag))
    return createElement(tag, attrs)
  if (tag === 'canvas') return null
  return createElement(tag, attrs, body)
}
