import type { GetServerSideProps } from "next";
import { randomUUID } from "node:crypto";
import { VeytraxaCanvas } from "veytraxa/react";

export const getServerSideProps: GetServerSideProps<{request: string}> = async () => ({
  props: {request: randomUUID()},
});
export default function Equipment({request}: {request:string}) {
  return <main><h1>Equipment inventory</h1><output data-request>{request}</output>
    <button>View specification</button><VeytraxaCanvas manifest="/veytraxa/cloud/data.json" placeholder={<p>Equipment preview</p>}/></main>;
}
