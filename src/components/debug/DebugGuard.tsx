import { Link } from 'react-router-dom';
import { ShieldOff } from 'lucide-react';
import { Card, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';

/**
 * Fallback component shown when debug routes are accessed but debug mode is disabled.
 * This should rarely be seen since routes won't be registered when VITE_ENABLE_DEBUG=false.
 */
export function DebugGuard() {
  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-background">
      <Card className="max-w-md w-full">
        <CardHeader className="text-center space-y-4">
          <div className="mx-auto">
            <ShieldOff className="w-16 h-16 text-muted-foreground" />
          </div>
          <CardTitle className="text-2xl">Debug Mode Disabled</CardTitle>
          <CardDescription className="text-base space-y-3">
            <p>The debug tools are not available because debug mode is currently disabled.</p>
            <p className="text-sm">
              To enable debug mode, set{' '}
              <code className="px-2 py-1 bg-muted rounded font-mono text-xs">
                VITE_ENABLE_DEBUG=true
              </code>{' '}
              in your <code className="font-mono text-xs">.env.local</code> file and restart the
              development server.
            </p>
          </CardDescription>
          <div className="pt-4">
            <Link to="/">
              <Button variant="outline" className="w-full">
                Return to Home
              </Button>
            </Link>
          </div>
        </CardHeader>
      </Card>
    </div>
  );
}
