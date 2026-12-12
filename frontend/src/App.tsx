import { useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import './App.css'

type ChatMessage = {
  id: string
  role: 'user' | 'assistant'
  content: string
}

type TravelSession = {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  messages: ChatMessage[]
}

type StoredState = {
  sessions: TravelSession[]
  activeSessionId: string | null
  error: string | null
}

type ChatResponse = {
  message?: unknown
  final_answer?: unknown
  detail?: unknown
}

const SESSIONS_KEY = 'travel-planner:sessions'
const ACTIVE_SESSION_KEY = 'travel-planner:active-session'

function loadStoredState(): StoredState {
  try {
    const storedSessions = localStorage.getItem(SESSIONS_KEY)
    const sessions = storedSessions
      ? (JSON.parse(storedSessions) as TravelSession[])
      : []
    const storedActiveId = localStorage.getItem(ACTIVE_SESSION_KEY)
    const activeSessionId = sessions.some(
      (session) => session.id === storedActiveId,
    )
      ? storedActiveId
      : (sessions[0]?.id ?? null)

    return { sessions, activeSessionId, error: null }
  } catch (error) {
    console.error('Unable to load saved travel sessions.', error)
    return {
      sessions: [],
      activeSessionId: null,
      error: 'Saved trips could not be loaded from this browser.',
    }
  }
}

function formatSessionDate(value: string) {
  return new Intl.DateTimeFormat('en', {
    month: 'short',
    day: 'numeric',
  }).format(new Date(value))
}

function App() {
  const [initialState] = useState(loadStoredState)
  const [sessions, setSessions] = useState(initialState.sessions)
  const sessionsRef = useRef(sessions)
  const [activeSessionId, setActiveSessionId] = useState(
    initialState.activeSessionId,
  )
  const [storageError, setStorageError] = useState(initialState.error)
  const [requestError, setRequestError] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [isSending, setIsSending] = useState(false)
  const [sessionError, setSessionError] = useState<string | null>(null)
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')

  const activeSession =
    sessions.find((session) => session.id === activeSessionId) ?? null
  const orderedSessions = [...sessions].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  )

  function updateSessions(
    update: (current: TravelSession[]) => TravelSession[],
  ) {
    const updatedSessions = update(sessionsRef.current)
    sessionsRef.current = updatedSessions
    setSessions(updatedSessions)

    try {
      localStorage.setItem(SESSIONS_KEY, JSON.stringify(updatedSessions))
      setStorageError(null)
    } catch (error) {
      console.error('Unable to save travel sessions.', error)
      setStorageError('Trips could not be saved in this browser.')
    }
  }

  function selectSession(sessionId: string | null) {
    setActiveSessionId(sessionId)
    try {
      if (sessionId) {
        localStorage.setItem(ACTIVE_SESSION_KEY, sessionId)
      } else {
        localStorage.removeItem(ACTIVE_SESSION_KEY)
      }
      setStorageError(null)
    } catch (error) {
      console.error('Unable to save the active travel session.', error)
      setStorageError('The selected trip could not be saved in this browser.')
    }
  }

  function startRename(session: TravelSession) {
    setEditingSessionId(session.id)
    setRenameDraft(session.title)
    setSessionError(null)
  }

  function cancelRename() {
    setEditingSessionId(null)
    setRenameDraft('')
  }

  function saveRename(sessionId: string) {
    const title = renameDraft.trim()
    if (!title) {
      setSessionError('A trip name cannot be empty.')
      return
    }

    updateSessions((current) =>
      current.map((session) =>
        session.id === sessionId
          ? { ...session, title, updatedAt: new Date().toISOString() }
          : session,
      ),
    )
    cancelRename()
    setSessionError(null)
  }

  async function deleteSession(session: TravelSession) {
    if (!window.confirm(`Delete "${session.title}" and its saved conversation?`)) {
      return
    }

    setSessionError(null)
    try {
      const response = await fetch(
        `/api/sessions/${encodeURIComponent(session.id)}`,
        { method: 'DELETE' },
      )
      if (!response.ok) {
        throw new Error(`The server could not delete this trip (${response.status}).`)
      }

      const remainingSessions = sessionsRef.current
        .filter((item) => item.id !== session.id)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      updateSessions(() => remainingSessions)

      if (activeSessionId === session.id) {
        selectSession(remainingSessions[0]?.id ?? null)
      }
      if (editingSessionId === session.id) {
        cancelRename()
      }
      setRequestError(null)
    } catch (error) {
      console.error('Unable to delete travel session.', error)
      setSessionError(
        error instanceof Error
          ? error.message
          : 'Unable to delete this trip. Please try again.',
      )
    }
  }

  function createSession() {
    const now = new Date().toISOString()
    const session: TravelSession = {
      id: crypto.randomUUID(),
      title: 'New trip',
      createdAt: now,
      updatedAt: now,
      messages: [],
    }

    updateSessions((current) => [session, ...current])
    selectSession(session.id)
    setDraft('')
    setRequestError(null)
  }

  async function sendMessage() {
    const message = draft.trim()
    if (!activeSession || !message || isSending) return

    const sessionId = activeSession.id
    const now = new Date().toISOString()
    const userMessage: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: message,
    }

    updateSessions((current) =>
      current.map((session) =>
        session.id === sessionId
          ? {
              ...session,
              title:
                session.messages.length === 0
                  ? message.slice(0, 40)
                  : session.title,
              updatedAt: now,
              messages: [...session.messages, userMessage],
            }
          : session,
      ),
    )
    setDraft('')
    setRequestError(null)
    setIsSending(true)

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: sessionId, message }),
      })
      const payload = (await response.json()) as ChatResponse

      if (!response.ok) {
        const detail =
          typeof payload.detail === 'string'
            ? payload.detail
            : `The travel service returned an error (${response.status}).`
        throw new Error(detail)
      }

      const reply = payload.message ?? payload.final_answer
      if (typeof reply !== 'string') {
        throw new Error('The travel service returned no response text.')
      }

      const assistantMessage: ChatMessage = {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: reply,
      }
      updateSessions((current) =>
        current.map((session) =>
          session.id === sessionId
            ? {
                ...session,
                updatedAt: new Date().toISOString(),
                messages: [...session.messages, assistantMessage],
              }
            : session,
        ),
      )
    } catch (error) {
      console.error('Unable to send the travel message.', error)
      setRequestError(
        error instanceof Error
          ? error.message
          : 'Unable to reach the travel service. Please try again.',
      )
    } finally {
      setIsSending(false)
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void sendMessage()
  }

  function handleComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void sendMessage()
    }
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="/" aria-label="Waypoint home">
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 32 32" fill="none">
              <path
                d="M16 3.5 28 27H4L16 3.5Z"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinejoin="round"
              />
              <path
                d="m16 11 4.5 9h-9L16 11Z"
                fill="currentColor"
              />
            </svg>
          </span>
          <span>
            <strong>waypoint</strong>
            <small>TRAVEL PLANNER</small>
          </span>
        </a>

        <button className="new-trip-button" type="button" onClick={createSession}>
          <span aria-hidden="true">+</span>
          New trip
        </button>

        <div className="session-heading">
          <span>Your trips</span>
          <span className="session-count">{sessions.length}</span>
        </div>

        <nav className="session-list" aria-label="Travel sessions">
          {orderedSessions.length === 0 ? (
            <p className="empty-sidebar">
              Your trip conversations will appear here.
            </p>
          ) : (
            orderedSessions.map((session) => (
              <div
                className={`session-item${session.id === activeSessionId ? ' is-active' : ''}`}
                key={session.id}
              >
                {editingSessionId === session.id ? (
                  <form
                    className="session-rename-form"
                    onSubmit={(event) => {
                      event.preventDefault()
                      saveRename(session.id)
                    }}
                  >
                    <input
                      aria-label={`Rename ${session.title}`}
                      autoFocus
                      maxLength={60}
                      value={renameDraft}
                      onChange={(event) => setRenameDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') cancelRename()
                      }}
                    />
                    <button
                      className="session-action"
                      type="submit"
                      aria-label="Save trip name"
                      title="Save"
                    >
                      ✓
                    </button>
                    <button
                      className="session-action"
                      type="button"
                      aria-label="Cancel renaming"
                      title="Cancel"
                      onClick={cancelRename}
                    >
                      ×
                    </button>
                  </form>
                ) : (
                  <>
                    <button
                      className="session-select"
                      type="button"
                      aria-current={
                        session.id === activeSessionId ? 'page' : undefined
                      }
                      onClick={() => {
                        selectSession(session.id)
                        setRequestError(null)
                      }}
                    >
                      <span className="session-icon" aria-hidden="true">
                        <svg viewBox="0 0 20 20" fill="none">
                          <path
                            d="M3 5.5h14v11H3v-11Zm3-3h8v3H6v-3Z"
                            stroke="currentColor"
                            strokeWidth="1.5"
                            strokeLinejoin="round"
                          />
                          <path d="M6 9h8M6 12h5" stroke="currentColor" strokeWidth="1.5" />
                        </svg>
                      </span>
                      <span className="session-copy">
                        <span className="session-title">{session.title}</span>
                        <span className="session-date">
                          {formatSessionDate(session.updatedAt)}
                        </span>
                      </span>
                    </button>
                    <div className="session-actions">
                      <button
                        className="session-action"
                        type="button"
                        aria-label={`Rename ${session.title}`}
                        title="Rename trip"
                        onClick={() => startRename(session)}
                      >
                        <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
                          <path
                            d="m12.8 4.2 3 3M4 16l.7-3.1L13.9 3.7a1.4 1.4 0 0 1 2 0l.4.4a1.4 1.4 0 0 1 0 2L7.1 15.3 4 16Z"
                            stroke="currentColor"
                            strokeWidth="1.5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </button>
                      <button
                        className="session-action delete-session-action"
                        type="button"
                        aria-label={`Delete ${session.title}`}
                        title="Delete trip"
                        onClick={() => void deleteSession(session)}
                      >
                        <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
                          <path
                            d="M4 6h12m-10 0 .7 10h6.6L14 6M8 6V4h4v2m-3 3v4m2-4v4"
                            stroke="currentColor"
                            strokeWidth="1.5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </button>
                    </div>
                  </>
                )}
              </div>
            ))
          )}
        </nav>
        {sessionError && (
          <p className="sidebar-error" role="alert">
            {sessionError}
          </p>
        )}

        <div className="sidebar-footer">
          <div className="footer-icon" aria-hidden="true">✦</div>
          <div>
            <strong>Travel, thoughtfully.</strong>
            <span>Your next story starts here.</span>
          </div>
        </div>
      </aside>

      <main className="main-panel">
        <header className="topbar">
          <div className="breadcrumb">
            <span>Workspace</span>
            <span className="breadcrumb-divider">/</span>
            <strong>{activeSession?.title ?? 'New conversation'}</strong>
          </div>
          <div className="connection-status">
            <span className="status-dot" />
            Travel assistant
          </div>
        </header>

        {storageError && (
          <div className="notice storage-notice" role="status">
            {storageError}
          </div>
        )}

        {activeSession ? (
          <section className="chat-layout" aria-label="Travel conversation">
            <div className="conversation">
              {activeSession.messages.length === 0 ? (
                <div className="welcome-panel">
                  <span className="eyebrow">YOUR PERSONAL TRAVEL PLANNER</span>
                  <h1>Where would you like to go?</h1>
                  <p>
                    Share a destination or an idea. We’ll help shape it into a
                    trip that feels like yours.
                  </p>
                  <div className="suggestion-list">
                    {[
                      'Plan a week in Japan',
                      'Find a relaxing beach getaway',
                      'Help me plan a weekend in Europe',
                    ].map((suggestion) => (
                      <button
                        key={suggestion}
                        type="button"
                        onClick={() => setDraft(suggestion)}
                      >
                        {suggestion}
                        <span aria-hidden="true">↗</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="message-list" aria-live="polite">
                  {activeSession.messages.map((message) => (
                    <article
                      className={`message-row ${message.role}`}
                      key={message.id}
                    >
                      {message.role === 'assistant' && (
                        <span className="assistant-avatar" aria-hidden="true">W</span>
                      )}
                      <div
                        className={`message-bubble${message.role === 'assistant' ? ' markdown-content' : ''}`}
                      >
                        {message.role === 'assistant' ? (
                          <ReactMarkdown remarkPlugins={[remarkGfm]}>
                            {message.content}
                          </ReactMarkdown>
                        ) : (
                          message.content
                        )}
                      </div>
                    </article>
                  ))}
                  {isSending && (
                    <div className="message-row assistant">
                      <span className="assistant-avatar" aria-hidden="true">W</span>
                      <div className="message-bubble typing-indicator">
                        Planning your next step
                        <span />
                        <span />
                        <span />
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {requestError && (
              <div className="notice request-notice" role="alert">
                {requestError}
              </div>
            )}

            <form className="composer" onSubmit={handleSubmit}>
              <textarea
                aria-label="Message your travel planner"
                placeholder="Tell me what kind of trip you have in mind..."
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={handleComposerKeyDown}
                rows={1}
                disabled={isSending}
              />
              <div className="composer-bottom">
                <span>Press Enter to send · Shift + Enter for a new line</span>
                <button
                  className="send-button"
                  type="submit"
                  aria-label="Send message"
                  disabled={!draft.trim() || isSending}
                >
                  <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
                    <path
                      d="M3 10h13m-5-5 5 5-5 5"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
              </div>
            </form>
            <p className="disclaimer">
              Trip details are suggestions until you confirm them with providers.
            </p>
          </section>
        ) : (
          <section className="empty-home">
            <span className="eyebrow">A LITTLE MORE WANDER, A LITTLE LESS WORRY</span>
            <h1>Make room for<br />somewhere new.</h1>
            <p>
              Start a trip to collect your ideas, plan the details, and keep
              everything in one place.
            </p>
            <button className="primary-button" type="button" onClick={createSession}>
              <span aria-hidden="true">+</span>
              Create your first trip
            </button>
          </section>
        )}
      </main>
    </div>
  )
}

export default App
