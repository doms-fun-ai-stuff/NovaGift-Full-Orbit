import { Link } from 'react-router-dom';
import { Wrench, AlertTriangle, Server, Database, Activity } from 'lucide-react';
import { Card, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';

const debugTools = [
  {
    id: 'ticker',
    title: 'Ticker Test',
    description: 'Price ticker component testing with mock data',
    icon: Activity,
    path: '/debug/ticker',
    features: ['Mock price generation', 'UI interaction testing', 'Modal conflict testing'],
  },
];

export function DebugHome() {
  const horizonUrl = import.meta.env.VITE_SOROBAN_RPC_URL || 'Not configured';
  const network = import.meta.env.VITE_NETWORK || 'testnet';
  const apiUrl = import.meta.env.VITE_API_URL || 'http://localhost:4000';

  return (
    <div className="max-w-6xl mx-auto p-6 space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-3xl font-bold flex items-center gap-2">
          <Wrench className="w-8 h-8" />
          Debug & Diagnostics Dashboard
        </h1>
        <p className="text-muted-foreground mt-2">Development tools for testing and automation</p>
      </div>

      {/* Warning Banner */}
      <Alert className="border-yellow-500 bg-yellow-50 dark:bg-yellow-950/20">
        <AlertTriangle className="h-4 w-4 text-yellow-600" />
        <AlertDescription className="text-sm">
          <strong>Debug Mode Active</strong> - These tools are for development only. Never enable in
          production. Set{' '}
          <code className="px-1 py-0.5 bg-yellow-100 dark:bg-yellow-900/50 rounded">
            VITE_ENABLE_DEBUG=false
          </code>{' '}
          to disable.
        </AlertDescription>
      </Alert>

      {/* Environment Info */}
      <Card className="border-muted">
        <CardHeader>
          <CardTitle className="text-lg flex items-center gap-2">
            <Server className="w-5 h-5" />
            Environment Configuration
          </CardTitle>
          <div className="mt-3 grid grid-cols-2 gap-4 text-sm">
            <div>
              <span className="text-muted-foreground">Network:</span>
              <code className="ml-2 px-2 py-1 bg-muted rounded">{network}</code>
            </div>
            <div>
              <span className="text-muted-foreground">API:</span>
              <code className="ml-2 px-2 py-1 bg-muted rounded">{apiUrl}</code>
            </div>
            <div className="col-span-2">
              <span className="text-muted-foreground">RPC:</span>
              <code className="ml-2 px-2 py-1 bg-muted rounded text-xs">{horizonUrl}</code>
            </div>
          </div>
        </CardHeader>
      </Card>

      {/* Debug Tools Grid */}
      <div className="grid gap-6 md:grid-cols-2">
        {debugTools.map((tool) => {
          const Icon = tool.icon;
          return (
            <Card
              key={tool.id}
              className="relative overflow-hidden hover:shadow-lg transition-shadow"
            >
              <CardHeader>
                <div className="flex items-start justify-between">
                  <div className="space-y-3 flex-1">
                    <CardTitle className="flex items-center gap-2">
                      <Icon className="w-5 h-5 text-primary" />
                      {tool.title}
                    </CardTitle>
                    <CardDescription className="text-sm">{tool.description}</CardDescription>

                    {/* Features list */}
                    <ul className="text-xs space-y-1 text-muted-foreground">
                      {tool.features.map((feature, idx) => (
                        <li key={idx} className="flex items-center gap-1">
                          <span className="w-1 h-1 bg-muted-foreground rounded-full" />
                          {feature}
                        </li>
                      ))}
                    </ul>

                    <div className="pt-2">
                      <Link to={tool.path}>
                        <Button size="sm" variant="outline" className="w-full">
                          Open Tool →
                        </Button>
                      </Link>
                    </div>
                  </div>
                </div>
              </CardHeader>
            </Card>
          );
        })}
      </div>

      {/* Quick Links */}
      <Card className="border-muted">
        <CardHeader>
          <CardTitle className="text-lg flex items-center gap-2">
            <Database className="w-5 h-5" />
            Additional Resources
          </CardTitle>
          <div className="mt-3 space-y-2 text-sm">
            <div>
              <a
                href="http://localhost:5555"
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary hover:underline"
              >
                Prisma Studio →
              </a>
              <span className="text-muted-foreground ml-2">Database GUI</span>
            </div>
            <div>
              <a
                href="/api/metrics"
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary hover:underline"
              >
                Prometheus Metrics →
              </a>
              <span className="text-muted-foreground ml-2">Performance monitoring</span>
            </div>
            <div>
              <Link to="/settings" className="text-primary hover:underline">
                Settings →
              </Link>
              <span className="text-muted-foreground ml-2">App configuration</span>
            </div>
          </div>
        </CardHeader>
      </Card>
    </div>
  );
}
