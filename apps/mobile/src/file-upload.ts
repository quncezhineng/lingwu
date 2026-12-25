import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import { Platform } from "react-native";
import type { Artifact } from "../../../packages/domain/src";
import { API_URL } from "./api";
import { fileMimeType } from "./file-kind";

interface UploadClient {
  readonly token: string;
  request<T>(path: string, body?: unknown, method?: string): Promise<T>;
}

const MAX_FILE_BYTES = 10 * 1024 * 1024;

const SUPPORTED_MIME_TYPES = [
  "application/pdf",
  "text/html",
  "text/markdown",
  "text/plain",
  "text/csv",
  "application/json",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
];

/** 只收图片的场景（如意见反馈附图）使用的类型白名单。 */
const IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/** DocumentPicker 选中的单个资源（web 端额外带原始 File）。 */
type PickedFile = {
  uri: string;
  name: string;
  mimeType?: string | null;
  size?: number;
  file?: File | null;
};

/**
 * 把一个已选中的本地文件导入工作区，返回导入后的产物。
 * 大小校验与 web / 原生两条上传路径集中在这里，供文件与图片两个入口共用。
 */
async function uploadPicked(api: UploadClient, file: PickedFile): Promise<Artifact> {
  const size = file.size ?? file.file?.size;
  if (size !== undefined && size > MAX_FILE_BYTES)
    throw new Error("Files must be 10 MB or smaller.");
  if (Platform.OS === "web") {
    if (!file.file) throw new Error("The selected file could not be read. Please choose it again.");
    const form = new FormData();
    form.append("file", file.file, file.name);
    return api.request<Artifact>("/api/files", form);
  }

  const uploaded = await FileSystem.uploadAsync(`${API_URL}/api/files`, file.uri, {
    httpMethod: "POST",
    uploadType: FileSystem.FileSystemUploadType.MULTIPART,
    fieldName: "file",
    mimeType: fileMimeType({ name: file.name, mimeType: file.mimeType ?? "" }),
    headers: { Authorization: `Bearer ${api.token}` },
  });
  const payload = JSON.parse(uploaded.body);
  if (uploaded.status < 200 || uploaded.status >= 300)
    throw new Error(payload.error || "Could not import this file.");
  return payload as Artifact;
}

/**
 * Opens the platform file picker and imports a supported document or image.
 * Cancellation returns undefined; import failures are left to the caller so each
 * surface can keep its local error/toast behavior.
 */
export async function pickAndUploadFile(api: UploadClient): Promise<Artifact | undefined> {
  const result = await DocumentPicker.getDocumentAsync({
    type: SUPPORTED_MIME_TYPES,
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (result.canceled) return undefined;

  const file = result.assets[0];
  if (!file) return undefined;
  return uploadPicked(api, file);
}

/**
 * 只选一张图片并导入工作区，供意见反馈等「仅收图片」的表单使用。
 * 取消时返回 undefined，单张失败仍抛给调用方，由表单展示错误。
 */
export async function pickAndUploadImage(api: UploadClient): Promise<Artifact | undefined> {
  const result = await DocumentPicker.getDocumentAsync({
    type: IMAGE_MIME_TYPES,
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (result.canceled) return undefined;

  const file = result.assets[0];
  if (!file) return undefined;
  return uploadPicked(api, file);
}
