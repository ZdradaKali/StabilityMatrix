import { Component, type ReactNode } from 'react'

/** Shows the error instead of a blank page if something crashes. */
export default class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="connect">
        <h1>Oups</h1>
        <div className="error">{String(this.state.error?.stack ?? this.state.error)}</div>
        <button className="primary" onClick={() => location.reload()}>
          Recharger
        </button>
        <button
          className="ghost"
          onClick={() => {
            localStorage.clear()
            location.reload()
          }}
        >
          Réinitialiser l'appli
        </button>
      </div>
    )
  }
}
