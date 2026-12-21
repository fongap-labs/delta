import { useEffect, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { Button, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionSecurityDialogProps, SessionSecurityRequest } from '../../contract/slots.ts'
import css from './SessionSecurity.module.css'

export function SessionSecurityDialog({
  useRequest, settle, listLockedSessions, deleteSession, authenticatorStatus, beginAuthenticatorSetup,
  confirmAuthenticatorSetup, lockSession, unlockSession, t,
}: SessionSecurityDialogProps) {
  const request = useRequest(value => value)
  if (request === null) return null
  if (request.kind === 'locked-list') {
    return <LockedSessionsDialog
      key="locked-list"
      close={settle}
      listLockedSessions={listLockedSessions}
      unlockSession={unlockSession}
      t={t}
    />
  }
  if (request.kind === 'lock') {
    return <LockSessionDialog
      key={`lock/${request.sessionId}`}
      request={request}
      close={settle}
      authenticatorStatus={authenticatorStatus}
      beginAuthenticatorSetup={beginAuthenticatorSetup}
      confirmAuthenticatorSetup={confirmAuthenticatorSetup}
      lockSession={lockSession}
      t={t}
    />
  }
  return <DeleteSessionDialog
    key={`delete/${request.sessionId}`}
    request={request}
    close={settle}
    deleteSession={deleteSession}
    t={t}
  />
}

function DeleteSessionDialog({ request, close, deleteSession, t }: {
  request: Extract<SessionSecurityRequest, { kind: 'delete' }>
  close: () => void
  deleteSession: SessionSecurityDialogProps['deleteSession']
  t: SessionSecurityDialogProps['t']
}) {
  const [isPending, setPending] = useState(false)
  const [error, setError] = useState('')
  const confirm = async (): Promise<void> => {
    setPending(true)
    setError('')
    try {
      await deleteSession(request.sessionId)
      close()
    } catch (reason: unknown) {
      setError(errorMessage(reason, t))
      setPending(false)
    }
  }
  return (
    <Modal
      open
      onClose={() => { if (!isPending) close() }}
      closeLabel={t('close')}
      title={t('security.delete.title')}
      description={t('security.delete.desc', { title: request.title })}
      tone="warning"
      footer={(
        <>
          <Button variant="outline" disabled={isPending} onClick={close}>{t('cancel')}</Button>
          <Button className={css.dangerAction} disabled={isPending} onClick={() => { void confirm() }}>
            {isPending ? t('security.pending') : t('security.delete.action')}
          </Button>
        </>
      )}
    >
      {error !== '' && <div className={css.error} role="alert">{error}</div>}
    </Modal>
  )
}

function LockSessionDialog({ request, close, authenticatorStatus, beginAuthenticatorSetup, confirmAuthenticatorSetup,
  lockSession, t }: {
  request: Extract<SessionSecurityRequest, { kind: 'lock' }>
  close: () => void
  authenticatorStatus: SessionSecurityDialogProps['authenticatorStatus']
  beginAuthenticatorSetup: SessionSecurityDialogProps['beginAuthenticatorSetup']
  confirmAuthenticatorSetup: SessionSecurityDialogProps['confirmAuthenticatorSetup']
  lockSession: SessionSecurityDialogProps['lockSession']
  t: SessionSecurityDialogProps['t']
}) {
  const [stage, setStage] = useState<'loading' | 'enroll' | 'verify'>('loading')
  const [uri, setUri] = useState('')
  const [code, setCode] = useState('')
  const [isPending, setPending] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const current = { active: true }
    const isActive = (): boolean => current.active
    void authenticatorStatus().then(async ({ configured: isConfigured }) => {
      if (!isActive()) return
      if (isConfigured) {
        setStage('verify')
        return
      }
      const setup = await beginAuthenticatorSetup()
      if (!isActive()) return
      setUri(setup.uri)
      setStage('enroll')
    }).catch((reason: unknown) => { if (isActive()) setError(errorMessage(reason, t)) })
    return () => { current.active = false }
  }, [authenticatorStatus, beginAuthenticatorSetup, t])
  const submit = async (): Promise<void> => {
    if (!/^\d{6}$/.test(code)) {
      setError(t('security.invalidCode'))
      return
    }
    await runSecurityAction(setPending, setError, setCode, t, async () => {
      if (stage === 'enroll') {
        await confirmAuthenticatorSetup(code)
      } else {
        await lockSession(request.sessionId, code)
      }
    }, () => { if (stage === 'enroll') setStage('verify'); else close() })
  }
  return (
    <Modal
      open
      onClose={() => { if (!isPending) close() }}
      closeLabel={t('close')}
      title={stage === 'enroll' || stage === 'loading' ? t('security.setup.title') : t('security.lock.title')}
      description={t('security.lock.desc', { title: request.title })}
      footer={(
        <>
          <Button variant="outline" disabled={isPending} onClick={close}>{t('cancel')}</Button>
          <Button variant="primary" disabled={isPending || stage === 'loading'} onClick={() => { void submit() }}>
            {isPending ? t('security.pending') : stage === 'enroll' ? t('security.setup.confirm') : t('security.lock.action')}
          </Button>
        </>
      )}
    >
      {stage === 'loading' && <div className={css.status} role="status">{t('security.loading')}</div>}
      {stage === 'enroll' && (
        <div className={css.enrollment}>
          <p>{t('security.setup.instructions')}</p>
          {uri !== '' && <QRCodeSVG className={css.qr} value={uri} size={184} marginSize={4} level="M" role="img" aria-label={t('security.setup.qr')} />}
        </div>
      )}
      {stage === 'verify' && <p className={css.instructions}>{t('security.code.instructions')}</p>}
      {(stage === 'enroll' || stage === 'verify') && (
        <SecurityCodeInput value={code} onChange={setCode} onSubmit={() => { void submit() }} t={t} />
      )}
      {error !== '' && <div className={css.error} role="alert">{error}</div>}
    </Modal>
  )
}

function LockedSessionsDialog({ close, listLockedSessions, unlockSession, t }: {
  close: () => void
  listLockedSessions: SessionSecurityDialogProps['listLockedSessions']
  unlockSession: SessionSecurityDialogProps['unlockSession']
  t: SessionSecurityDialogProps['t']
}) {
  const [items, setItems] = useState<Awaited<ReturnType<typeof listLockedSessions>>>([])
  const [selectedId, setSelectedId] = useState<string>()
  const [code, setCode] = useState('')
  const [isPending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  useEffect(() => {
    let isCurrent = true
    void listLockedSessions().then((value) => { if (isCurrent) setItems(value) })
      .catch((reason: unknown) => { if (isCurrent) setError(errorMessage(reason, t)) })
      .finally(() => { if (isCurrent) setIsLoading(false) })
    return () => { isCurrent = false }
  }, [listLockedSessions, t])
  const unlock = async (sessionId: SessionId): Promise<void> => {
    if (!/^\d{6}$/.test(code)) {
      setError(t('security.invalidCode'))
      return
    }
    await runSecurityAction(setPending, setError, setCode, t, async () => {
      await unlockSession(sessionId, code)
    }, () => {
      setItems(rows => rows.filter(row => row.sessionId !== sessionId))
      setSelectedId(undefined)
    })
  }
  return (
    <Modal open onClose={() => { if (!isPending) close() }} closeLabel={t('close')} title={t('locked.title')}>
      {isLoading && <div className={css.status} role="status">{t('security.loading')}</div>}
      {!isLoading && items.length === 0 && error === '' && <div className={css.status}>{t('locked.empty')}</div>}
      <div className={css.lockedList}>
        {items.map((item) => {
          return (
            <div className={css.lockedRow} key={item.sessionId}>
              <span className={css.lockedTitle}>{item.title || item.sessionId}</span>
              <Button size="sm" variant="outline" disabled={isPending} onClick={() => {
                setSelectedId(item.sessionId)
                setError('')
              }}>{t('security.unlock.action')}</Button>
              {selectedId === item.sessionId && (
                <div className={css.unlockForm}>
                  <SecurityCodeInput value={code} onChange={setCode} onSubmit={() => { void unlock(item.sessionId) }} t={t} />
                  <Button size="sm" variant="primary" disabled={isPending} onClick={() => { void unlock(item.sessionId) }}>
                    {isPending ? t('security.pending') : t('security.unlock.action')}
                  </Button>
                </div>
              )}
            </div>
          )
        })}
      </div>
      {error !== '' && <div className={css.error} role="alert">{error}</div>}
      <div className={css.footer}><Button variant="outline" disabled={isPending} onClick={close}>{t('close')}</Button></div>
    </Modal>
  )
}

function SecurityCodeInput({ value, onChange, onSubmit, t }: {
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  t: SessionSecurityDialogProps['t']
}) {
  return (
    <label className={css.codeField}>
      <span>{t('security.code.label')}</span>
      <Input
        autoComplete="one-time-code"
        inputMode="numeric"
        maxLength={6}
        pattern="[0-9]{6}"
        placeholder={t('security.code.placeholder')}
        value={value}
        onChange={(event) => { onChange(event.currentTarget.value.replace(/\D/g, '').slice(0, 6)) }}
        onKeyDown={(event) => { if (event.key === 'Enter') onSubmit() }}
      />
    </label>
  )
}

async function runSecurityAction(
  setPending: (value: boolean) => void,
  setError: (value: string) => void,
  setCode: (value: string) => void,
  t: SessionSecurityDialogProps['t'],
  action: () => Promise<void>,
  onSuccess: () => void,
): Promise<void> {
  setPending(true)
  setError('')
  try {
    await action()
    setCode('')
    onSuccess()
  } catch (reason: unknown) {
    setCode('')
    setError(errorMessage(reason, t))
  } finally {
    setPending(false)
  }
}

function errorMessage(reason: unknown, t: SessionSecurityDialogProps['t']): string {
  const message = reason instanceof Error ? reason.message : String(reason)
  if (message.includes('session/active')) return t('security.active')
  if (message.includes('authenticator-invalid')) return t('security.invalidCode')
  return t('security.failed')
}
