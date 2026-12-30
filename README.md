# Fabline

手機優先的 KPI 看板。直接讀各廠的 Prometheus，看板在網頁上自己拉，存檔後所有人都看得到。
後端 Python（FastAPI + SQLite）；前端是純瀏覽器檔案，不需要 Node 或建置步驟，也不連外部 CDN，內網可用。

## 啟動（只需要 Python 3.11 以上）

```bash
pip install -r requirements.txt
# 要直接讀 Oracle 才需要：pip install -r requirements-oracle.txt
FABLINE_ADMIN_PASSWORD=改成你的密碼 FABLINE_DEMO=1 python -m app     # http://<server>:8080
```

執行時不連任何外網，只連你在 Setup 填的 Prometheus 和 Spec 來源。前端檔案都在 `app/static`，不需要 Node。

## 放進公司的 CI/CD

給 pipeline template 的資訊：

| 項目 | 值 |
|---|---|
| 安裝 | `pip install -r requirements.txt`（走公司 PyPI mirror） |
| 測試 | `pip install pytest && python -m pytest`（測試本身不需要網路） |
| 啟動 | `python -m app` |
| Port | 環境變數 `PORT`，預設 8080 |
| 健康檢查 | `GET /healthz` |
| 密碼變數 | `FABLINE_ADMIN_PASSWORD`，選用 `FABLINE_VIEWER_PASSWORD`、`PROM_*`、`SPEC_*`、`LLM_*` |
| 資料目錄 | 環境變數 `FABLINE_DATA`，預設 `./data` |

兩件事一定要設對：

1. **`FABLINE_DATA` 要指向部署時不會被清掉的磁碟**（固定目錄或 persistent volume）。看板和設定都存在裡面，放在程式目錄下，重新部署就可能消失。請用本機磁碟或區塊儲存，SQLite 不適合放在 NFS/SMB 網路磁碟。
2. **只跑 1 個 instance**，不要開 autoscale。

若 template 需要容器，`Dockerfile` 可指定公司的 base image 和 mirror：
`docker build --build-arg BASE_IMAGE=<公司 python image> --build-arg PIP_INDEX_URL=<公司 mirror> .`
不需要容器的話，`Dockerfile`、`docker-compose.yml`、`.env.example` 都用不到。

`FABLINE_DEMO=1` 只在第一次啟動、資料庫還是空的時候有作用，會放入 4 個模擬廠和範例看板。

## 接上公司資料，照順序做（都在 Setup 裡）

1. **Data sources**：每個 Prometheus 一筆，按 Test connection。也可以填 Grafana 的 datasource proxy 網址加 service account token。
2. **Fabs**：廠別代碼要和 `FAB` label 的值一致，並選它的 data source。到這一步告警就會出現。
3. **Alarm and trend rules**：確認 label 名稱，並設定「所有 KPI 共用的趨勢查詢」。
   Prometheus 內建告警 metric 是大寫 `ALERTS`。若 `FAB` 只設在 `external_labels`，本地 `ALERTS` 不會有它，請從查詢拿掉 `FAB="$fab"`。
4. **Spec limits**（選用）：從公司 API 或 Oracle 讀 USL/LSL/UCL/LCL。
5. **KPI catalog**（選用）：顯示名稱、單位、分組、例外的查詢。可從 Excel 整批貼上。

### 不能直連 Prometheus，只能用 Python 取資料

1. 複製 `connectors/example.py` 成 `connectors/company.py`，把 `query` 和 `query_range` 兩個函式的內容換成公司現有的取資料寫法。
2. 部署後，在 Data sources 選 **Python code** 和這個檔案，**Site** 填廠別（會傳進函式，一個檔案可以服務所有廠）。
3. 按 Test connection。程式出錯時，錯誤訊息會直接顯示在畫面上。

回傳格式和 Prometheus 相同即可：完整 JSON、其中的 `data`，或只有結果清單都接受。前提是取資料的程式要能執行任意 PromQL。
檔案會進版控，密碼請從環境變數讀取。改動後要重新啟動網站。

### KPI 很多時，不要一個一個設

一條樣板就能畫出全部 KPI：

| 你的 metric 長相 | 樣板 |
|---|---|
| 每個 KPI 一個 metric | `$metric{FAB="$fab",$entity}` |
| 名稱放在 label | `kpi_value{KPI="$kpi",FAB="$fab",$entity}` |
| 分散在兩個 metric | `{__name__=~"kpi_a\|kpi_b",KPI="$kpi",FAB="$fab",$entity}` |
| 某一廠有前綴 | 該廠覆寫為 `f14_$metric{...}` |

優先順序：該 KPI 在該廠的設定 > 該 KPI 的設定 > Spec table（只管限值）> 該廠的樣板 > 共用樣板。

| 變數 | 內容 |
|---|---|
| `$fab` | 廠別代碼 |
| `$kpi` | 告警裡的 KPI 名稱 |
| `$metric` | KPI 對應的 metric，沒設就等於 `$kpi` |
| `$entity` | 點進來的那筆告警的機台，例如 `TOOL="ETX01"`；沒有就是空的 |
| `$__interval` `$__rate_interval` `$__range` | 和 Grafana 相同 |
| 自訂 | 在 Fabs 的 Variables 加 |

看 7d、30d 時每個點相隔很久，短暫超限可能落在兩點之間。要保證看得到，樣板可改為 `max_over_time($metric{...}[$__interval])`。

## AI 摘要

看板上的 **AI summary** 區塊會用文字說明該廠目前最需要注意什麼，每一項都能點進趨勢圖。
在 Setup > AI summary 填 LiteLLM 的網址、token，按 Load list 選模型，再用 Write a summary now 試寫。任何 OpenAI 相容端點都可以。

- **數字由程式計算**：告警數、最新值、限值、近一小時走向等由程式從 Prometheus 算好，模型只負責排序和說明。
- **防止亂寫**：每一項都必須對應真實告警；引用了資料裡沒有的數字，該句會被刪除。但文字判斷仍可能出錯，不能取代工程判斷。
- **費用可控**：同一廠、同一區塊共用一份摘要。告警有變動才重寫，最短間隔預設 10 分鐘；沒變動則每小時一次；沒有告警就不呼叫。只有有人打開看板時才會產生。
- **不會空白**：沒設定 AI 或模型沒回應時，改用嚴重度排序。
- **送出的內容**：廠別、KPI 名稱、機台、數值與限值。試寫後可展開 What was sent to the model 查看全文。
- **補充知識**：把關鍵 KPI、機台命名、檢查順序寫在 What the model should know，摘要會更貼近現場。

token 可寫成 `env:LLM_TOKEN`，從伺服器環境變數讀取。

## 開發環境摸不到資料時

在外面用 demo 資料設計，Setup > Export and import 下載 JSON，帶進公司後匯入，只勾 Boards、KPI catalog。
密碼、token 和自訂 header 不會被匯出。已有的 Grafana dashboard 可用 Boards > New board > From Grafana 匯入（Classic JSON）。

## 資料量與更新

- 伺服器會合併相同查詢並共用結果：同一看板 100 人看，和 1 人看對 Prometheus 的負擔接近。
- 預設每 60 秒自動更新；手機切到背景時停止，回來立即更新。比 Prometheus 的 `evaluation_interval` 更快沒有意義。
- 每條線最多約 180 點，每張圖最多 8 條（KPI 圖以最異常的優先），畫面捲到才載入。
- 每個 Prometheus 同時最多 8 個查詢；某廠連不上只影響該廠。
- 請維持單一 worker，快取在記憶體裡。

## 權限與安全

- 觀看預設不用登入。`FABLINE_VIEWER_PASSWORD` 可讓觀看也要密碼；要用公司 SSO 請放在反向代理後面。
- 只有編輯者能執行自訂 PromQL 或改設定。
- token 可寫成 `env:PROM_xxx`、`env:SPEC_xxx` 或 `env:LLM_xxx`，從伺服器環境變數讀取，不存進資料庫。
- 對外請走 HTTPS。備份 `/data` 即可；看板保留最近 30 個版本。

## 已知限制

- 限值以「目前的值」畫成水平線，不畫歷史上的限值變更。
- Oracle 使用 thin mode，不用安裝 client，需要資料庫 12.1 以上。
- 編輯權限只有一組共用密碼，沒有個人帳號。

## 測試

`pip install pytest && python -m pytest`
