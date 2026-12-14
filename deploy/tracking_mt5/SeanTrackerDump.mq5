//+------------------------------------------------------------------+
//| SeanTrackerDump.mq5  (SEAN ALGO Trade Tracking, VPS side)        |
//| Started by tracking_mt5_worker.py through the terminal's         |
//| /config start-up ([StartUp] Script=..., ShutdownTerminal=1).     |
//| READ ONLY: reads the account, open positions and deal history    |
//| and writes them to MQL5\Files\sean_dump.json. It never sends,    |
//| changes or closes an order.                                      |
//| Request file MQL5\Files\sean_req.txt = "<login>;<since UTC unix>"|
//+------------------------------------------------------------------+
#property copyright "SEAN ALGO"
#property version   "1.00"
#property strict

#define REQ_FILE "sean_req.txt"
#define OUT_FILE "sean_dump.json"

long g_off = 0;   // trade-server time minus UTC, seconds

string Esc(string s)
{
   StringReplace(s, "\\", "\\\\");
   StringReplace(s, "\"", "\\\"");
   StringReplace(s, "\r", " ");
   StringReplace(s, "\n", " ");
   StringReplace(s, "\t", " ");
   return s;
}

// progress marker for the worker (MQL5\Files\sean_mark.txt), so a stalled run can be told apart from a slow one
void Mark(string what)
{
   int h = FileOpen("sean_mark.txt", FILE_WRITE | FILE_TXT | FILE_ANSI);
   if(h == INVALID_HANDLE) return;
   FileWriteString(h, what);
   FileClose(h);
}

string Num(double v, int digits = 5) { return DoubleToString(v, digits); }

string Iso(datetime serverTime)
{
   datetime utc = (datetime)((long)serverTime - g_off);
   MqlDateTime t; TimeToStruct(utc, t);
   return StringFormat("%04d-%02d-%02dT%02d:%02d:%02dZ", t.year, t.mon, t.day, t.hour, t.min, t.sec);
}

void WriteOut(string s)
{
   uchar data[];
   int n = StringToCharArray(s, data, 0, StringLen(s), CP_UTF8);
   int h = FileOpen(OUT_FILE + ".tmp", FILE_WRITE | FILE_BIN);
   if(h == INVALID_HANDLE) { Print("SeanTrackerDump: cannot write ", OUT_FILE); return; }
   FileWriteArray(h, data, 0, n);
   FileClose(h);
   FileMove(OUT_FILE + ".tmp", 0, OUT_FILE, FILE_REWRITE);
}

void Fail(string code, string msg)
{
   WriteOut("{\"ok\":false,\"code\":\"" + code + "\",\"error\":\"" + Esc(msg) + "\"}");
}

string AccountJson()
{
   return "{\"login\":\"" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + "\""
        + ",\"server\":\"" + Esc(AccountInfoString(ACCOUNT_SERVER)) + "\""
        + ",\"currency\":\"" + Esc(AccountInfoString(ACCOUNT_CURRENCY)) + "\""
        + ",\"company\":\"" + Esc(AccountInfoString(ACCOUNT_COMPANY)) + "\""
        + ",\"balance\":" + Num(AccountInfoDouble(ACCOUNT_BALANCE), 2)
        + ",\"equity\":" + Num(AccountInfoDouble(ACCOUNT_EQUITY), 2)
        + ",\"trade_allowed\":" + (AccountInfoInteger(ACCOUNT_TRADE_ALLOWED) ? "true" : "false") + "}";
}

void OnStart()
{
   Mark("started " + _Symbol);
   long want = 0, since = 0;
   int h = FileOpen(REQ_FILE, FILE_READ | FILE_TXT | FILE_ANSI);
   if(h != INVALID_HANDLE)
   {
      string parts[];
      if(StringSplit(FileReadString(h), ';', parts) >= 2)
      {
         want  = StringToInteger(parts[0]);
         since = StringToInteger(parts[1]);
      }
      FileClose(h);
   }
   if(want <= 0) { Fail("no_request", "no request file"); return; }

   // wait for the broker connection and the account (up to 90 s)
   for(int i = 0; i < 180 && !(TerminalInfoInteger(TERMINAL_CONNECTED) && AccountInfoInteger(ACCOUNT_LOGIN) == want); i++)
      Sleep(500);
   if(!TerminalInfoInteger(TERMINAL_CONNECTED)) { Fail("not_connected", "could not connect to the broker"); return; }
   if(AccountInfoInteger(ACCOUNT_LOGIN) != want) { Fail("wrong_account", "the terminal shows another account"); return; }
   Sleep(1500);   // let the account properties settle
   if(AccountInfoInteger(ACCOUNT_TRADE_ALLOWED))
   {
      // the MAIN (trading) password: read nothing; the worker wipes the stored password
      WriteOut("{\"ok\":false,\"code\":\"main_password\",\"account\":" + AccountJson() + "}");
      return;
   }

   // history arrives in the background after a login: wait until the deal count stops growing
   int n = 0, last = -1;
   for(int i = 0; i < 12; i++)
   {
      HistorySelect(0, TimeCurrent() + 3 * 86400);
      n = HistoryDealsTotal();
      if(i > 0 && n == last) break;
      last = n;
      Sleep(2500);
   }
   g_off = (long)(MathRound(((double)TimeTradeServer() - (double)TimeGMT()) / 1800.0) * 1800);

   // position id -> entry deal (time, price, volume, commission)
   ulong posIds[]; datetime posTime[]; double posPrice[]; double posVol[]; double posComm[];
   for(int i = 0; i < n; i++)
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

   string deals = "";
   for(int i = 0; i < n; i++)
   {
      ulong d = HistoryDealGetTicket(i);
      datetime t = (datetime)HistoryDealGetInteger(d, DEAL_TIME);
      if((long)t - g_off < since) continue;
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
               entryComm = posVol[k] > 0 ? posComm[k] * MathMin(1.0, vol / posVol[k]) : posComm[k];
               break;
            }
         string side = type == DEAL_TYPE_SELL ? "BUY" : "SELL";   // the closing deal is opposite to the position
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
      if(item != "") deals += (deals == "" ? "" : ",") + item;
   }

   string pos = "";
   int np = PositionsTotal();
   for(int i = 0; i < np; i++)
   {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      string side = PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY ? "BUY" : "SELL";
      pos += (pos == "" ? "" : ",");
      pos += "{\"ticket\":\"" + IntegerToString((long)ticket) + "\""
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

   // trading still off? (a main password can show trading allowed a moment after the login)
   bool tradeNow = (bool)AccountInfoInteger(ACCOUNT_TRADE_ALLOWED);
   if(tradeNow)
   {
      WriteOut("{\"ok\":false,\"code\":\"main_password\",\"account\":" + AccountJson() + "}");
      return;
   }
   WriteOut("{\"ok\":true,\"account\":" + AccountJson() + ",\"offset\":" + IntegerToString(g_off)
            + ",\"history_total\":" + IntegerToString(n) + ",\"deals\":[" + deals + "],\"positions\":[" + pos + "]}");
}
