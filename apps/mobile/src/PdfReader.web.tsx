import { useEffect, useState } from "react";
import { View } from "react-native";
import { Text } from "./app-text";
import { useTranslation } from "./i18n";
import { ChevronLeft, ChevronRight, Minus, Plus } from "./icons";
import { Button, colors, ErrorNotice, s } from "./ui";

interface PdfReaderProps {
  url: string;
  token: string;
  pageCount: number;
}
export default function PdfReader({ url, token, pageCount }: PdfReaderProps) {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(100);
  const [blobUrl, setBlobUrl] = useState("");
  const [error, setError] = useState("");
  // 文件字节只在源 URL 变化时取一次；翻页/缩放只改 fragment，不再回源请求。
  useEffect(() => {
    let active = true;
    let objectUrl = "";
    setBlobUrl("");
    setError("");
    void fetch(url, { headers: { Authorization: `Bearer ${token}` } })
      .then((response) => {
        if (!response.ok) {
          throw new Error(`${response.status} ${response.statusText}`.trim());
        }
        return response.blob();
      })
      .then((blob) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setBlobUrl(objectUrl);
      })
      .catch((e) => {
        if (active) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url, token]);
  return (
    <View style={{ gap: 12 }}>
      <View style={[s.between, { gap: 8, flexWrap: "wrap" }]}>
        <View style={[s.row, { gap: 8 }]}>
          <Button small icon={ChevronLeft} disabled={page <= 1} onPress={() => setPage(page - 1)}>
            {t("tools.pdfPrevious")}
          </Button>
          <Text style={s.small}>
            {page} / {pageCount}
          </Text>
          <Button
            small
            icon={ChevronRight}
            disabled={page >= pageCount}
            onPress={() => setPage(page + 1)}
          >
            {t("tools.pdfNext")}
          </Button>
        </View>
        <View style={[s.row, { gap: 8 }]}>
          <Button small icon={Minus} disabled={zoom <= 50} onPress={() => setZoom(zoom - 25)}>
            {t("tools.pdfZoomOut")}
          </Button>
          <Text style={s.small}>{zoom}%</Text>
          <Button small icon={Plus} disabled={zoom >= 200} onPress={() => setZoom(zoom + 25)}>
            {t("tools.pdfZoomIn")}
          </Button>
        </View>
      </View>
      <ErrorNotice error={error} />
      {blobUrl ? (
        <iframe
          title={t("tools.pdfReaderTitle")}
          src={`${blobUrl}#page=${page}&zoom=${zoom}`}
          style={{
            height: 570,
            width: "100%",
            border: 0,
            borderRadius: 17,
            background: colors.viewport,
          }}
        />
      ) : (
        !error && <Text style={s.small}>{t("tools.pdfLoading")}</Text>
      )}
      <Text style={s.small}>{t("tools.pdfReaderHint")}</Text>
    </View>
  );
}
