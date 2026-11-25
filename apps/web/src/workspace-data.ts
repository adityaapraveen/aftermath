import {useMutation, useQuery, useQueryClient} from "@tanstack/react-query";
import {api} from "./api.ts";

export function endpoint(workspace: string, path: string) {
  return "workspaces/" + workspace + "/" + path;
}

export function useData<T>(workspace: string, path: string, live = false) {
  return useQuery({queryKey:[workspace,path],queryFn:()=>api<T>(endpoint(workspace,path)),refetchInterval:live?15_000:false});
}

export function useAction<T,V>(workspace:string,mutationFn:(value:V)=>Promise<T>) {
  const cache=useQueryClient();
  return useMutation({mutationFn,onSuccess:()=>cache.invalidateQueries({queryKey:[workspace]})});
}
