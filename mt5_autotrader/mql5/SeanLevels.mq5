//+------------------------------------------------------------------+
//| SeanLevels.mq5 - draws SEAN ALGO trade plans on the chart.        |
//| Reads MQL5\Files\sean_levels.csv (written by Claude / tools) every |
//| 2 seconds and redraws when the file changes. Only rows for this    |
//| chart's symbol are drawn. Removing the indicator removes drawings. |
//|                                                                    |
//| Row format (';' separated, '#' = comment):                         |
//|   HLINE;SYMBOL;price;0;t1;0;color;style;width;label                |
//|   ZONE ;SYMBOL;price1;price2;t1;t2;color;style;width;label         |
//|   TEXT ;SYMBOL;price;0;t1;0;color;0;fontsize;label                 |
//| t = unix seconds (UTC = Exness server time), 0 = whole chart.      |
//| style: 0 solid, 1 dash, 2 dot. color: #RRGGBB.                     |
//+------------------------------------------------------------------+
#property copyright "SEAN ALGO"
#property version   "1.00"
#property indicator_chart_window
#property indicator_plots 0

input string InpFile = "sean_levels.csv";

#define PFX "SEAN_"
datetime g_mtime = 0;
long     g_size  = -1;

// StringToInteger does not read hex, so parse two hex digits by hand.
int Hex2(string s)
{
   StringToUpper(s);
   int v = 0;
   for(int i = 0; i < StringLen(s); i++)
   {
      ushort ch = StringGetCharacter(s, i);
      int d = (ch >= '0' && ch <= '9') ? ch - '0' : (ch >= 'A' && ch <= 'F') ? ch - 'A' + 10 : 0;
      v = v * 16 + d;
   }
   return v;
}

color HexColor(string s)
{
   StringReplace(s, "#", "");
   if(StringLen(s) != 6) return clrSilver;
   int r = Hex2(StringSubstr(s, 0, 2));
   int g = Hex2(StringSubstr(s, 2, 2));
   int b = Hex2(StringSubstr(s, 4, 2));
   return (color)((b << 16) | (g << 8) | r);
}

ENUM_LINE_STYLE Style(int s)
{
   if(s == 1) return STYLE_DASH;
   if(s == 2) return STYLE_DOT;
   return STYLE_SOLID;
}

void Clear() { ObjectsDeleteAll(0, PFX); }

void Draw()
{
   Clear();
   int h = FileOpen(InpFile, FILE_READ | FILE_TXT | FILE_ANSI | FILE_SHARE_READ | FILE_SHARE_WRITE);
   if(h == INVALID_HANDLE) { ChartRedraw(); return; }
   int n = 0;
   while(!FileIsEnding(h))
   {
      string line = FileReadString(h);
      StringTrimLeft(line); StringTrimRight(line);
      if(line == "" || StringGetCharacter(line, 0) == '#') continue;
      string f[];
      if(StringSplit(line, ';', f) < 10) continue;
      for(int i = 0; i < ArraySize(f); i++) { StringTrimLeft(f[i]); StringTrimRight(f[i]); }
      if(f[1] != _Symbol) continue;
      string kind = f[0];
      double p1 = StringToDouble(f[2]), p2 = StringToDouble(f[3]);
      datetime t1 = (datetime)StringToInteger(f[4]), t2 = (datetime)StringToInteger(f[5]);
      color c = HexColor(f[6]);
      int st = (int)StringToInteger(f[7]), w = (int)StringToInteger(f[8]);
      string label = f[9];
      string name = PFX + IntegerToString(n++);
      if(kind == "HLINE")
      {
         if(t1 > 0)   // ray from t1 to the right
         {
            ObjectCreate(0, name, OBJ_TREND, 0, t1, p1, t1 + 3600, p1);
            ObjectSetInteger(0, name, OBJPROP_RAY_RIGHT, true);
         }
         else
            ObjectCreate(0, name, OBJ_HLINE, 0, 0, p1);
         ObjectSetInteger(0, name, OBJPROP_COLOR, c);
         ObjectSetInteger(0, name, OBJPROP_STYLE, Style(st));
         ObjectSetInteger(0, name, OBJPROP_WIDTH, MathMax(1, w));
         ObjectSetString(0, name, OBJPROP_TEXT, label);
         // price tag on the right edge
         string tl = name + "_t";
         ObjectCreate(0, tl, OBJ_TEXT, 0, TimeCurrent() + PeriodSeconds() * 3, p1);
         ObjectSetString(0, tl, OBJPROP_TEXT, label);
         ObjectSetInteger(0, tl, OBJPROP_COLOR, c);
         ObjectSetInteger(0, tl, OBJPROP_FONTSIZE, 8);
         ObjectSetInteger(0, tl, OBJPROP_ANCHOR, ANCHOR_LEFT_LOWER);
      }
      else if(kind == "ZONE")
      {
         if(t1 <= 0) t1 = TimeCurrent() - PeriodSeconds() * 100;
         if(t2 <= 0) t2 = TimeCurrent() + PeriodSeconds() * 60;
         ObjectCreate(0, name, OBJ_RECTANGLE, 0, t1, p1, t2, p2);
         ObjectSetInteger(0, name, OBJPROP_COLOR, c);
         ObjectSetInteger(0, name, OBJPROP_STYLE, Style(st));
         ObjectSetInteger(0, name, OBJPROP_WIDTH, MathMax(1, w));
         ObjectSetInteger(0, name, OBJPROP_FILL, false);
         ObjectSetInteger(0, name, OBJPROP_BACK, true);
         ObjectSetString(0, name, OBJPROP_TEXT, label);
         if(label != "")
         {
            string tl = name + "_t";
            ObjectCreate(0, tl, OBJ_TEXT, 0, t1, MathMax(p1, p2));
            ObjectSetString(0, tl, OBJPROP_TEXT, label);
            ObjectSetInteger(0, tl, OBJPROP_COLOR, c);
            ObjectSetInteger(0, tl, OBJPROP_FONTSIZE, 8);
            ObjectSetInteger(0, tl, OBJPROP_ANCHOR, ANCHOR_LEFT_LOWER);
         }
      }
      else if(kind == "TEXT")
      {
         ObjectCreate(0, name, OBJ_TEXT, 0, t1 > 0 ? t1 : TimeCurrent(), p1);
         ObjectSetString(0, name, OBJPROP_TEXT, label);
         ObjectSetInteger(0, name, OBJPROP_COLOR, c);
         ObjectSetInteger(0, name, OBJPROP_FONTSIZE, w > 0 ? w : 9);
         ObjectSetInteger(0, name, OBJPROP_ANCHOR, ANCHOR_LEFT_LOWER);
      }
      else continue;
      ObjectSetInteger(0, name, OBJPROP_SELECTABLE, false);
      ObjectSetInteger(0, name, OBJPROP_HIDDEN, true);
   }
   FileClose(h);
   ChartRedraw();
}

bool Changed()
{
   int h = FileOpen(InpFile, FILE_READ | FILE_TXT | FILE_ANSI | FILE_SHARE_READ | FILE_SHARE_WRITE);
   if(h == INVALID_HANDLE)
   {
      bool was = g_size != -1;
      g_size = -1; g_mtime = 0;
      return was;
   }
   datetime mt = (datetime)FileGetInteger(h, FILE_MODIFY_DATE);
   long sz = (long)FileSize(h);
   FileClose(h);
   if(mt != g_mtime || sz != g_size) { g_mtime = mt; g_size = sz; return true; }
   return false;
}

int OnInit()
{
   IndicatorSetString(INDICATOR_SHORTNAME, "SEAN Levels");
   Changed();
   Draw();
   EventSetTimer(2);
   return INIT_SUCCEEDED;
}

void OnDeinit(const int reason) { EventKillTimer(); Clear(); ChartRedraw(); }

void OnTimer() { if(Changed()) Draw(); }

int OnCalculate(const int rates_total, const int prev_calculated, const int begin, const double &price[])
{
   return rates_total;
}
