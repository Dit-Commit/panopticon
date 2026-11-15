import { Card, PageHeader } from '../components/Card';
import { EmptyState } from '../components/States';

export default function Placeholder({ title }: { title: string }) {
  return (
    <>
      <PageHeader title={title} />
      <Card>
        <EmptyState title="Not built yet">This page is on the roadmap in contract/FRONTEND.md.</EmptyState>
      </Card>
    </>
  );
}
