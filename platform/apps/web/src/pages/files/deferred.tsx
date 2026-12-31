import { Suspense, use, useState, type ComponentType } from "react";
import { Button, Modal } from "../../components/ui";

/**
 * Split an optional Files view without suspending the mounted directory.
 * Only a module promise is shared. Props, account state and results live
 * inside the mounted view. A failed import is retryable and never replaces
 * the whole workspace. Render and data errors belong to the view itself.
 */
export function deferredView<P extends object>(label: string, load: () => Promise<ComponentType<P>>, dismiss?: (props: P) => void) {
  type Ticket = Promise<ComponentType<P> | null>;
  let pending: Ticket | undefined;
  function request() {
    return (pending ??= load().catch(() => {
      pending = undefined;
      return null;
    }));
  }

  function Content({ ticket, props, retry }: { ticket: Ticket; props: P; retry: () => void }) {
    const View = use(ticket);
    if (View) return <View {...props} />;
    const message = (
      <div className="files-notice" role="alert">
        Couldn’t load {label}. Check your connection.{" "}
        <Button size="sm" onClick={retry}>
          Retry
        </Button>
      </div>
    );
    return dismiss ? (
      <Modal open title={label} onClose={() => dismiss(props)}>
        {message}
      </Modal>
    ) : (
      message
    );
  }

  // Own the ticket outside the boundary so React can retry a suspended
  // render without repeating a rejected import in a loop.
  return function Deferred(props: P) {
    const [ticket, setTicket] = useState(request);
    return (
      <Suspense
        fallback={
          <span className="files-opening" role="status">
            Opening {label}…
          </span>
        }
      >
        <Content ticket={ticket} props={props} retry={() => setTicket(request())} />
      </Suspense>
    );
  };
}
