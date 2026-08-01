import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { ScanDetail } from '@/lib/api-client';

type Service = ScanDetail['services'][number];
type Model = Service['models'][number];

export function ServiceCard({ service }: { service: Service }) {
  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-2">
          <div>
            <CardTitle className="text-lg flex items-center gap-2">
              {service.name}
              {service.hasSequelize ? (
                <Badge variant="success">Sequelize {service.sequelizeVersion ?? ''}</Badge>
              ) : (
                <Badge variant="secondary">No Sequelize</Badge>
              )}
            </CardTitle>
            <CardDescription className="font-mono text-xs">
              {service.relativePath || '<repo root>'}
            </CardDescription>
          </div>
          <div className="text-right text-xs text-muted-foreground space-y-0.5">
            {service.packageJsonName && (
              <div>
                <span className="text-muted-foreground">pkg:</span>{' '}
                <code>{service.packageJsonName}</code>
                {service.packageJsonVersion ? `@${service.packageJsonVersion}` : ''}
              </div>
            )}
            {service.modelsDirPath && (
              <div>
                <span className="text-muted-foreground">models:</span>{' '}
                <code>{service.modelsDirPath}</code>
              </div>
            )}
            {service.migrationsDirPath && (
              <div>
                <span className="text-muted-foreground">migrations:</span>{' '}
                <code>{service.migrationsDirPath}</code>
              </div>
            )}
          </div>
        </div>
      </CardHeader>

      {service.models.length > 0 && (
        <CardContent className="space-y-4">
          {service.models.map((m) => (
            <ModelBlock key={m.id} model={m} />
          ))}
        </CardContent>
      )}
    </Card>
  );
}

function ModelBlock({ model }: { model: Model }) {
  return (
    <div className="rounded-md border">
      <div className="flex items-center justify-between gap-2 border-b px-4 py-2 bg-muted/40">
        <div className="flex items-center gap-2">
          <span className="font-semibold">{model.modelName}</span>
          <Badge variant="outline">{model.definitionStyle}</Badge>
          <code className="text-xs text-muted-foreground">table: {model.tableName}</code>
        </div>
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          {model.timestamps && <Badge variant="secondary">timestamps</Badge>}
          {model.paranoid && <Badge variant="secondary">paranoid</Badge>}
          {model.underscored && <Badge variant="secondary">underscored</Badge>}
        </div>
      </div>

      <div className="px-4 py-1 text-xs text-muted-foreground font-mono">{model.filePath}</div>

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-1/4">Field</TableHead>
            <TableHead className="w-1/4">Type</TableHead>
            <TableHead className="w-12">Null</TableHead>
            <TableHead className="w-12">PK</TableHead>
            <TableHead>Default</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {model.columns.map((c) => (
            <TableRow key={c.id}>
              <TableCell className="font-mono text-xs">
                {c.fieldName}
                {c.fieldName !== c.columnName && (
                  <span className="text-muted-foreground"> ({c.columnName})</span>
                )}
              </TableCell>
              <TableCell>
                <div className="font-mono text-xs">{renderType(c.normalizedType)}</div>
                <div className="text-[10px] text-muted-foreground">{c.rawType}</div>
              </TableCell>
              <TableCell>{c.allowNull ? '✓' : '—'}</TableCell>
              <TableCell>{c.primaryKey ? '✓' : '—'}</TableCell>
              <TableCell className="text-xs font-mono">{c.defaultValueRaw ?? '—'}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      {model.indexes.length > 0 && (
        <div className="border-t px-4 py-2 text-xs space-y-1">
          <div className="text-muted-foreground">Indexes:</div>
          {model.indexes.map((i) => (
            <div key={i.id} className="font-mono">
              {i.unique && <span className="text-green-600">UNIQUE </span>}
              {i.name ?? '<unnamed>'} ({i.fields.join(', ')})
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function renderType(normalized: unknown): string {
  if (!normalized || typeof normalized !== 'object') return 'UNKNOWN';
  const n = normalized as Record<string, unknown>;
  const kind = String(n.kind ?? 'UNKNOWN');
  switch (kind) {
    case 'STRING':
    case 'CHAR':
      return `${kind}(${n.length ?? '?'})`;
    case 'DECIMAL':
    case 'FLOAT':
    case 'DOUBLE':
      return `${kind}(${n.precision ?? '?'}, ${n.scale ?? '?'})`;
    case 'INTEGER':
      return `INTEGER${n.unsigned ? ' UNSIGNED' : ''}${n.length ? `(${n.length})` : ''}`;
    case 'BIGINT':
    case 'TINYINT':
    case 'SMALLINT':
    case 'MEDIUMINT':
      return `${kind}${n.unsigned ? ' UNSIGNED' : ''}`;
    case 'ENUM':
      return `ENUM(${(n.values as string[] | undefined)?.join(', ') ?? ''})`;
    case 'TEXT':
      return n.size ? `${n.size}TEXT` : 'TEXT';
    default:
      return kind;
  }
}
