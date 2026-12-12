import { randomUUID } from "node:crypto";
import { NativeViewer } from "../viewers";
export const dynamic = "force-dynamic";
export default function LiveEquipment() {
  return <main><h1>Live equipment inventory</h1><output data-request>{randomUUID()}</output>
    <button>View specification</button><NativeViewer /></main>;
}
