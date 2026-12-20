import { HostPanel } from "@/components/host-panel";

export default async function HostPage({ params }: PageProps<"/rooms/[id]/host">) {
  return <HostPanel roomId={(await params).id} />;
}
