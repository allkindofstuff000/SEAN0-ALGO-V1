//+------------------------------------------------------------------+
//| SeanAlgoTracker.mq5                                              |
//| Pushes this account's balance, open positions and closed trade   |
//| history to SEAN ALGO Trade Tracking (https://seanalgo.tech).     |
//| READ ONLY: it never opens, closes or changes any order.          |
//|                                                                  |
//| Setup:                                                           |
//|  1. Tools > Options > Expert Advisors > tick "Allow WebRequest"  |
//|     and add https://seanalgo.tech                                |
//|  2. Attach this EA to any one chart of the account you added.    |
//|  3. Paste the Sync key shown in Trade Tracking into the inputs,  |
//|     OR leave it empty and save the key as the file               |
//|     SeanAlgoTracker.key in the MT5 Common Files folder           |
//|     (...\MetaQuotes\Terminal\Common\Files).                      |
//+------------------------------------------------------------------+
#property copyright "SEAN ALGO"
#property version   "1.04"
#property strict

input string SyncUrl      = "https://seanalgo.tech/api/tracking/sync"; // Sync URL (from Trade Tracking)
input string SyncKey      = "";   // Sync key (empty = read the key file SeanAlgoTracker.key in Common Files)
input int    IntervalSec  = 60;   // Sync every N seconds

#define BATCH 1000
#define EA_VERSION "1.04"
#define LIVE_SEC   3      // v1.04: open positions + equity are pushed within 3 s of a change
#define KEY_FILE   "SeanAlgoTracker.key"

datetime g_lastFullSync = 0;   // server time of the last successful FULL history push
bool     g_blocked      = false; // wrong key / wrong account: stop until the inputs (or the key file) change
bool     g_wasOffline   = true;  // MT5 was not connected at the last tick: next push is a full one
string   g_key          = "";    // the sync key in use (input, or the key file)
datetime g_lastSync     = 0;     // local time of the last history sync (every IntervalSec)
string   g_lastLive     = "";    // positions + equity last sent (a live push only goes out when it changes)
datetime g_liveWait     = 0;     // after a failed live push, wait until this local time
datetime g_lastPing     = 0;     // last "MT5 is logged out" notice (at most one a minute)

//--- helpers ---------------------------------------------------------
string Esc(string s)
{
   StringReplace(s, "\\", "\\\\");
   StringReplace(s, "\"", "\\\"");
   // any control character (tab, line break, ...) breaks strict JSON: make it a space
   int n = StringLen(s);
   for(int i = 0; i < n; i++)
      if(StringGetCharacter(s, i) < 32) StringSetCharacter(s, i, ' ');
   return s;
}

int ServerOffset()
{
   // seconds the trade server clock is ahead of UTC, rounded to 15 min
   long diff = (long)TimeTradeServer() - (long)TimeGMT();
   return (int)(MathRound(diff / 900.0) * 900);
}

string Iso(datetime serverTime)
{
   datetime utc = (datetime)((long)serverTime - ServerOffset());
   MqlDateTime t; TimeToStruct(utc, t);
   return StringFormat("%04d-%02d-%02dT%02d:%02d:%02dZ", t.year, t.mon, t.day, t.hour, t.min, t.sec);
}

string Num(double v, int digits = 5) { return DoubleToString(v, digits); }

// The key file in the Common Files folder. Keeps only printable ASCII (the key is ASCII), so a BOM,
// UTF-16 zeros, spaces or line breaks from any editor do not matter.
string ReadKeyFile()
{
   int h = FileOpen(KEY_FILE, FILE_READ | FILE_BIN | FILE_COMMON | FILE_SHARE_READ);
   if(h == INVALID_HANDLE) return "";
   int size = (int)MathMin((double)FileSize(h), 4096.0);
   uchar buf[];
   ArrayResize(buf, size);
   int n = (int)FileReadArray(h, buf, 0, size);
   FileClose(h);
   string s = "";
   for(int i = 0; i < n; i++)
      if(buf[i] > 32 && buf[i] < 127) s += CharToString(buf[i]);
   return s;
}

bool Post(string body)
{
   char data[]; char result[]; string resHeaders;
   StringToCharArray(body, data, 0, StringLen(body), CP_UTF8);
   string headers = "Content-Type: application/json\r\nX-Sync-Key: " + g_key + "\r\n";
   ResetLastError();
   int code = WebRequest("POST", SyncUrl, headers, 15000, data, result, resHeaders);
   if(code == -1)
   {
      Print("SEAN ALGO Tracker: WebRequest failed (", GetLastError(),
            "). Add https://seanalgo.tech to Tools > Options > Expert Advisors > Allow WebRequest.");
      return false;
   }
   if(code == 401 || code == 409)
   {
      // wrong key, or the key belongs to another account: no point retrying every minute
      g_blocked = true;
      Print("SEAN ALGO Tracker: ", CharArrayToString(result, 0, -1, CP_UTF8),
            " Fix the inputs (F7) to start syncing again.");
      return false;
   }
   if(code != 200)
   {
      Print("SEAN ALGO Tracker: server answered ", code, " ", CharArrayToString(result, 0, -1, CP_UTF8));
      return false;
   }
   return true;
}

string PositionsJson()
{
   string out = "[";
   int n = PositionsTotal();
   for(int i = 0; i < n; i++)
   {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      string side = PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY ? "BUY" : "SELL";
      if(StringLen(out) > 1) out += ",";
      out += "{\"ticket\":\"" + IntegerToString((long)ticket) + "\""
           + ",\"symbol\":\"" + Esc(PositionGetString(POSITION_SYMBOL)) + "\""
           + ",\"side\":\"" + side + "\""
           + ",\"lots\":" + Num(PositionGetDouble(POSITION_VOLUME), 2)
           + ",\"openPrice\":" + Num(PositionGetDouble(POSITION_PRICE_OPEN))
           + ",\"currentPrice\":" + Num(PositionGetDouble(POSITION_PRICE_CURRENT))
           + ",\"sl\":" + Num(PositionGetDouble(POSITION_SL))
           + ",\"tp\":" + Num(PositionGetDouble(POSITION_TP))
           + ",\"magic\":" + IntegerToString(PositionGetInteger(POSITION_MAGIC))
           + ",\"profit\":" + Num(PositionGetDouble(POSITION_PROFIT) + PositionGetDouble(POSITION_SWAP), 2)
           + ",\"openedAt\":\"" + Iso((datetime)PositionGetInteger(POSITION_TIME)) + "\"}";
   }
   return out + "]";
}

string Head()
{
   return "{\"login\":\"" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + "\""
        + ",\"server\":\"" + Esc(AccountInfoString(ACCOUNT_SERVER)) + "\""
        + ",\"currency\":\"" + Esc(AccountInfoString(ACCOUNT_CURRENCY)) + "\""
        + ",\"eaVersion\":\"" + EA_VERSION + "\""
        + ",\"balance\":" + Num(AccountInfoDouble(ACCOUNT_BALANCE), 2)
        + ",\"equity\":" + Num(AccountInfoDouble(ACCOUNT_EQUITY), 2)
        + ",\"positions\":" + PositionsJson();
}

// v1.04: MT5 is not connected to the broker (logged out, wrong password, no internet to the broker).
// Its history and positions are a frozen copy then, so send nothing from them: only tell the server,
// once a minute, so Trade Tracking can say "MT5 logged out" instead of looking up to date.
void OfflinePing()
{
   g_lastLive = "";   // push the live state again as soon as MT5 is back
   if(g_blocked || g_key == "" || SyncUrl == "" || AccountInfoInteger(ACCOUNT_LOGIN) <= 0) return;
   if(TimeLocal() - g_lastPing < 60) return;
   g_lastPing = TimeLocal();
   Post("{\"login\":\"" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + "\""
        + ",\"server\":\"" + Esc(AccountInfoString(ACCOUNT_SERVER)) + "\""
        + ",\"eaVersion\":\"" + EA_VERSION + "\",\"connected\":false,\"positions\":[],\"deals\":[]}");
}

//--- main sync -------------------------------------------------------
void Sync()
{
   g_lastSync = TimeLocal();
   if(g_blocked)
   {
      // a new key saved in the key file (after "Issue new sync key") unblocks without touching MT5
      string fresh = "";
      if(StringLen(SyncKey) == 0) fresh = ReadKeyFile();
      if(fresh == "" || fresh == g_key) return;
      g_key = fresh; g_blocked = false;
      Print("SEAN ALGO Tracker: new key found in Common\\Files\\", KEY_FILE, ", syncing again.");
   }
   if(SyncUrl == "" || g_key == "")
   {
      Print("SEAN ALGO Tracker: no sync key. Paste it in the EA inputs, or save it as Common\\Files\\", KEY_FILE, ".");
      return;
   }
   // Not logged in yet (MT5 starting up, or the connection dropped): the login reads 0 and the
   // history is still the old cached copy. Wait, and send everything once it is back.
   if(!TerminalInfoInteger(TERMINAL_CONNECTED) || AccountInfoInteger(ACCOUNT_LOGIN) <= 0)
   {
      g_wasOffline = true;
      OfflinePing();
      return;
   }

   // A full push at start, after any disconnect, and every hour (deals closed while the PC was off
   // can arrive late); in between only the last 2 days are resent.
   bool full = g_wasOffline || g_lastFullSync == 0 || TimeTradeServer() - g_lastFullSync >= 3600;
   datetime from = full ? 0 : TimeTradeServer() - 2 * 86400;
   datetime now  = TimeTradeServer() + 86400;
   if(!HistorySelect(0, now)) return;

   int total = HistoryDealsTotal();

   // Map position id -> entry deal (time, price, volume, commission)
   ulong    posIds[];  datetime posTime[];  double posPrice[];  double posVol[];  double posComm[];
   ArrayResize(posIds, 0); ArrayResize(posTime, 0); ArrayResize(posPrice, 0); ArrayResize(posVol, 0); ArrayResize(posComm, 0);
   for(int i = 0; i < total; i++)
   {
      ulong d = HistoryDealGetTicket(i);
      if(HistoryDealGetInteger(d, DEAL_ENTRY) != DEAL_ENTRY_IN) continue;
      int k = ArraySize(posIds);
      ArrayResize(posIds, k + 1); ArrayResize(posTime, k + 1); ArrayResize(posPrice, k + 1);
      ArrayResize(posVol, k + 1); ArrayResize(posComm, k + 1);
      posIds[k]   = (ulong)HistoryDealGetInteger(d, DEAL_POSITION_ID);
      posTime[k]  = (datetime)HistoryDealGetInteger(d, DEAL_TIME);
      posPrice[k] = HistoryDealGetDouble(d, DEAL_PRICE);
      posVol[k]   = HistoryDealGetDouble(d, DEAL_VOLUME);
      posComm[k]  = HistoryDealGetDouble(d, DEAL_COMMISSION);
   }

   string batch = ""; int inBatch = 0; bool ok = true;
   for(int i = 0; i < total && !g_blocked; i++)
   {
      ulong d = HistoryDealGetTicket(i);
      datetime t = (datetime)HistoryDealGetInteger(d, DEAL_TIME);
      if(t < from) continue;
      long type  = HistoryDealGetInteger(d, DEAL_TYPE);
      long entry = HistoryDealGetInteger(d, DEAL_ENTRY);
      string item = "";

      if(type == DEAL_TYPE_BALANCE)
      {
         double amt = HistoryDealGetDouble(d, DEAL_PROFIT);
         item = "{\"ticket\":\"" + IntegerToString((long)d) + "\""
              + ",\"kind\":\"" + (amt >= 0 ? "deposit" : "withdrawal") + "\""
              + ",\"closedAt\":\"" + Iso(t) + "\""
              + ",\"profit\":" + Num(amt, 2) + "}";
      }
      else if((type == DEAL_TYPE_BUY || type == DEAL_TYPE_SELL) &&
              (entry == DEAL_ENTRY_OUT || entry == DEAL_ENTRY_OUT_BY || entry == DEAL_ENTRY_INOUT))
      {
         ulong pid = (ulong)HistoryDealGetInteger(d, DEAL_POSITION_ID);
         double vol = HistoryDealGetDouble(d, DEAL_VOLUME);
         string openedAt = "null"; string openPrice = "null"; double entryComm = 0;
         for(int k = 0; k < ArraySize(posIds); k++)
            if(posIds[k] == pid)
            {
               openedAt = "\"" + Iso(posTime[k]) + "\"";
               openPrice = Num(posPrice[k]);
               // a partial close carries only its share of the entry commission
               entryComm = posVol[k] > 0 ? posComm[k] * MathMin(1.0, vol / posVol[k]) : posComm[k];
               break;
            }
         // closing deal direction is opposite to the position direction
         string side = type == DEAL_TYPE_SELL ? "BUY" : "SELL";
         item = "{\"ticket\":\"" + IntegerToString((long)d) + "\""
              + ",\"kind\":\"trade\""
              + ",\"symbol\":\"" + Esc(HistoryDealGetString(d, DEAL_SYMBOL)) + "\""
              + ",\"side\":\"" + side + "\""
              + ",\"lots\":" + Num(vol, 2)
              + ",\"openPrice\":" + openPrice
              + ",\"closePrice\":" + Num(HistoryDealGetDouble(d, DEAL_PRICE))
              + ",\"openedAt\":" + openedAt
              + ",\"closedAt\":\"" + Iso(t) + "\""
              + ",\"profit\":" + Num(HistoryDealGetDouble(d, DEAL_PROFIT), 2)
              + ",\"commission\":" + Num(HistoryDealGetDouble(d, DEAL_COMMISSION) + entryComm, 2)
              + ",\"swap\":" + Num(HistoryDealGetDouble(d, DEAL_SWAP), 2)
              + ",\"magic\":" + IntegerToString(HistoryDealGetInteger(d, DEAL_MAGIC))
              + ",\"comment\":\"" + Esc(HistoryDealGetString(d, DEAL_COMMENT)) + "\"}";
      }
      if(item == "") continue;

      batch += (inBatch > 0 ? "," : "") + item;
      inBatch++;
      if(inBatch >= BATCH)
      {
         ok = ok && Post(Head() + ",\"deals\":[" + batch + "]}");
         batch = ""; inBatch = 0;
      }
   }
   if(g_blocked) return;
   ok = ok && Post(Head() + ",\"deals\":[" + batch + "]}");
   if(ok) g_lastLive = LiveSig();
   if(ok && full)
   {
      g_lastFullSync = TimeTradeServer();
      g_wasOffline = false;
   }
}

int OnInit()
{
   g_blocked = false;
   g_key = SyncKey;
   StringTrimLeft(g_key);
   StringTrimRight(g_key);
   if(g_key == "")
   {
      g_key = ReadKeyFile();
      if(g_key != "") Print("SEAN ALGO Tracker: using the sync key from Common\\Files\\", KEY_FILE);
   }
   EventSetTimer(LIVE_SEC);
   Sync();
   return INIT_SUCCEEDED;
}

// v1.04: what the dashboard shows live (open positions with their current price and P&L, equity).
string LiveSig()
{
   return PositionsJson() + "|" + Num(AccountInfoDouble(ACCOUNT_EQUITY), 2) + "|" + Num(AccountInfoDouble(ACCOUNT_BALANCE), 2);
}

// Push only the live part (no history) when it changed since the last push.
void LivePush()
{
   if(g_blocked || g_key == "" || SyncUrl == "" || TimeLocal() < g_liveWait) return;
   if(!TerminalInfoInteger(TERMINAL_CONNECTED) || AccountInfoInteger(ACCOUNT_LOGIN) <= 0)
   {
      g_wasOffline = true;
      OfflinePing();
      return;
   }
   string sig = LiveSig();
   if(sig == g_lastLive) return;
   if(Post(Head() + ",\"deals\":[]}")) g_lastLive = sig;
   else g_liveWait = TimeLocal() + 30;
}

void OnDeinit(const int reason) { EventKillTimer(); }

void OnTimer()
{
   if(TimeLocal() - g_lastSync >= MathMax(15, IntervalSec)) Sync();
   else LivePush();
}

void OnTradeTransaction(const MqlTradeTransaction &trans, const MqlTradeRequest &req, const MqlTradeResult &res)
{
   if(trans.type == TRADE_TRANSACTION_DEAL_ADD) Sync();
}
