import { LinkButton } from "@/components/ui/Button";
import { EmptyState, Page } from "@/components/ui/Layout";

/** Unknown address inside the app (an old bookmark, a deleted document): say so and lead back to the overview. */
export default function NotFound() {
  return (
    <Page>
      <EmptyState
        className="mt-10"
        title="Diese Seite gibt es nicht"
        description="Vielleicht wurde das Dokument gelöscht oder der Link ist veraltet. Ihre Daten sind davon nicht betroffen."
        action={<LinkButton href="/dashboard" variant="primary">Zur Übersicht</LinkButton>}
      />
    </Page>
  );
}
