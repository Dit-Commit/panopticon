import { Link } from 'react-router-dom';
import { Card, PageHeader } from '../components/Card';
import { EmptyState } from '../components/States';

export default function NotFound() {
  return (
    <>
      <PageHeader title="Page not found" />
      <Card>
        <EmptyState title="Nothing at this address">
          The link may be mistyped or out of date.{' '}
          <Link to="/" className="font-medium text-accent hover:underline">
            Go to Overview
          </Link>
        </EmptyState>
      </Card>
    </>
  );
}
