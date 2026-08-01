'use client';

import { useState } from 'react';
import { Activity, Boxes, Database, Zap } from 'lucide-react';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ServiceCard } from './service-card';
import { DriftSection } from './drift-section';
import { QueryAnalysisSection } from './query-analysis-section';
import { OptimizationSection } from './optimization-section';
import type { ScanDetail } from '@/lib/api-client';

type TabValue = 'drift' | 'query' | 'optimization' | 'services';

export function ScanTabs({ scan }: { scan: ScanDetail }) {
  const [tab, setTab] = useState<TabValue>('drift');

  return (
    <Tabs value={tab} onValueChange={(v) => setTab(v as TabValue)}>
      <TabsList>
        <TabsTrigger value="drift">
          <Database className="h-3.5 w-3.5" /> Drift detection
        </TabsTrigger>
        <TabsTrigger value="query">
          <Activity className="h-3.5 w-3.5" /> Query analysis
        </TabsTrigger>
        <TabsTrigger value="optimization">
          <Zap className="h-3.5 w-3.5" /> Optimization
        </TabsTrigger>
        <TabsTrigger value="services" badge={scan.services.length}>
          <Boxes className="h-3.5 w-3.5" /> Services
        </TabsTrigger>
      </TabsList>

      <TabsContent value="drift">
        <DriftSection scanId={scan.id} />
      </TabsContent>

      <TabsContent value="query">
        <QueryAnalysisSection scanId={scan.id} />
      </TabsContent>

      <TabsContent value="optimization">
        <OptimizationSection scanId={scan.id} />
      </TabsContent>

      <TabsContent value="services">
        {scan.services.length === 0 ? (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Boxes className="h-4 w-4" />
                No services detected
              </CardTitle>
              <CardDescription>
                {scan.status === 'COMPLETED'
                  ? 'No Node services with Sequelize models were found in this repository.'
                  : 'Scan in progress — services will appear here as they are detected.'}
              </CardDescription>
            </CardHeader>
          </Card>
        ) : (
          <div className="space-y-3">
            {scan.services.map((svc) => (
              <ServiceCard key={svc.id} service={svc} />
            ))}
          </div>
        )}
      </TabsContent>
    </Tabs>
  );
}
