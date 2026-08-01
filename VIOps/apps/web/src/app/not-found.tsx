import Link from 'next/link';
import { Button } from '@/components/ui/button';

export default function NotFound() {
  return (
    <div className="flex flex-col items-center justify-center py-20 space-y-4">
      <h1 className="text-3xl font-bold">Not found</h1>
      <p className="text-muted-foreground">The resource you requested doesn&apos;t exist.</p>
      <Button asChild>
        <Link href="/repositories">Go to repositories</Link>
      </Button>
    </div>
  );
}
