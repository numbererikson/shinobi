import { Link, useRouteError } from 'react-router-dom';
import { Button } from '../components/ui/Button';
import { errorMessage } from '../lib/api';

/** Shown instead of a blank screen when a page fails while it renders. */
export function RouteError() {
  const error = useRouteError();
  return (
    <div className="h-viewport flex items-center justify-center p-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl text-text mb-2">Something went wrong</h1>
        <p className="text-sm text-text-muted mb-2">This page could not be shown.</p>
        <p className="text-sm text-danger mb-4 break-words">{errorMessage(error)}</p>
        <div className="flex items-center justify-center gap-4">
          <Button variant="primary" onClick={() => window.location.reload()}>
            Reload
          </Button>
          <Link to="/" className="text-sm text-accent hover:underline">
            Back to projects
          </Link>
        </div>
      </div>
    </div>
  );
}
