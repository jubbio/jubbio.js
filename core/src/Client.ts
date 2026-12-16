import { EventEmitter } from 'events';
import WebSocket from 'ws';
import { 
  ClientOptions, 
  GatewayPayload, 
  ReadyEventData,
  APIGuild,
  APIInteraction,
  APIMessage,
  APIVoiceServerUpdate,
  APIChannel,
  APIUser
} from './types';
import { GatewayOpcodes, GatewayIntentBits } from './enums';
import { Collection } from './utils/Collection';
import { User } from './structures/User';
import { Guild } from './structures/Guild';
import { Message } from './structures/Message';
import { createInteraction, Interaction } from './structures/Interaction';
import { BaseChannel, createChannel } from './structures/Channel';
import { REST } from './rest/REST';
import { ApplicationCommandManager } from './managers/ApplicationCommandManager';

/**
 * Voice adapter creator type for @jubbio/voice compatibility
 */
type VoiceAdapterCreator = (methods: {
  onVoiceServerUpdate(data: any): void;
  onVoiceStateUpdate(data: any): void;
  destroy(): void;
}) => {
  sendPayload(payload: any): boolean;
  destroy(): void;
};

/**
 * Main client class
 */
export class Client extends EventEmitter {
  /** Client options */
  public readonly options: ClientOptions;
  
  /** REST API client */
  public readonly rest: REST;
  
  /** The bot user */
  public user: User | null = null;
  
  /** Application ID */
  public applicationId: string | null = null;
  
  /** Application object with commands manager */
  public application: {
    id: string | null;
    commands: ApplicationCommandManager;
  } | null = null;
  
  /** Cached guilds */
  public guilds: Collection<string, Guild> = new Collection();
  
  /** Cached channels */
  public channels: Collection<string, BaseChannel> = new Collection();
  
  /** Cached users */
  public users: Collection<string, User> = new Collection();
  
  /** Voice adapter management */
  public voice: {
    adapters: Map<string, VoiceAdapterCreator>;
  };
  
  /** WebSocket connection */
  private ws: WebSocket | null = null;
  
  /** Bot token */
  private token: string = '';
  
  /** Session ID */
  private sessionId: string | null = null;
  
  /** Sequence number */
  private sequence: number | null = null;
  
  /** Heartbeat interval */
  private heartbeatInterval: NodeJS.Timeout | null = null;
  
  /** Gateway URL */
  private gatewayUrl: string;

  /** Last heartbeat sent timestamp (for ping calculation) */
  private _lastHeartbeatSent: number = 0;

  /** WebSocket ping (round-trip latency in ms) */
  public ping: number = -1;
  
  /** Voice state update handlers (for voice adapters) */
  private voiceStateHandlers: Map<string, (data: any) => void> = new Map();
  private voiceServerHandlers: Map<string, (data: any) => void> = new Map();
  private voiceDestroyHandlers: Map<string, () => void> = new Map();

  /** Whether the client is currently in the login flow */
  private _loginState: 'idle' | 'connecting' | 'ready' = 'idle';

  /** Reconnect attempt counter */
  private _reconnectAttempts: number = 0;

  /** Maximum reconnect attempts before giving up */
  private readonly _maxReconnectAttempts: number = 5;

  /** Whether the current socket received OP 7 before closing */
  private reconnectRequested = false;
  private reconnectTimer: NodeJS.Timeout | null = null;

  /** Cached intents value */
  private _intentsValue?: number;

  constructor(options: ClientOptions) {
    super();
    this.options = options;
    this.gatewayUrl = options.gatewayUrl || 'wss://realtime.jubbio.com/ws/bot';
    this.rest = new REST(options.apiUrl);
    
    // Initialize voice adapter system
    this.voice = {
      adapters: new Map()
    };
  }

  /**
   * Calculate intents value
   */
  private getIntentsValue(): number {
    // Cache the intents value for checkIntent() lookups
    if (this._intentsValue !== undefined) {
      return this._intentsValue;
    }
    if (typeof this.options.intents === 'number') {
      this._intentsValue = this.options.intents;
    } else {
      this._intentsValue = this.options.intents.reduce((acc, intent) => acc | intent, 0);
    }
    return this._intentsValue;
  }

  /**
   * Check if a specific intent is enabled. Emits a 'warn' event if the intent
   * is not enabled, allowing library consumers to catch misconfiguration early.
   * 
   * @param intent - The GatewayIntentBits flag to check
   * @param feature - Human-readable description of the feature requiring this intent
   * @returns true if the intent is enabled, false otherwise
   */
  private checkIntent(intent: GatewayIntentBits, feature: string): boolean {
    const intents = this.getIntentsValue();
    const hasIntent = (intents & intent) === intent;
    if (!hasIntent) {
      this.emit('warn', `Missing intent for ${feature}. Enable GatewayIntentBits.${GatewayIntentBits[intent]} to use this feature.`);
    }
    return hasIntent;
  }

  /**
   * Gateway close code descriptions
   */
  private static readonly CLOSE_CODES: Record<number, { message: string; reconnectable: boolean }> = {
    4000: { message: 'Bilinmeyen hata (Unknown error)', reconnectable: true },
    4001: { message: 'Bilinmeyen opcode gönderildi (Unknown opcode)', reconnectable: true },
    4002: { message: 'Geçersiz payload gönderildi (Decode error)', reconnectable: true },
    4003: { message: 'Henüz kimlik doğrulaması yapılmadı (Not authenticated)', reconnectable: true },
    4004: { message: 'Geçersiz bot token\'ı (Authentication failed)', reconnectable: false },
    4005: { message: 'Zaten kimlik doğrulaması yapılmış (Already authenticated)', reconnectable: true },
    4007: { message: 'Geçersiz sequence numarası (Invalid seq)', reconnectable: true },
    4008: { message: 'Rate limit aşıldı (Rate limited)', reconnectable: true },
    4009: { message: 'Oturum zaman aşımına uğradı (Session timed out)', reconnectable: true },
    4010: { message: 'Geçersiz shard yapılandırması (Invalid shard)', reconnectable: false },
    4011: { message: 'Sharding gerekli (Sharding required)', reconnectable: false },
    4014: { message: 'İzin verilmeyen intent\'ler istendi (Disallowed intents)', reconnectable: false },
  };

  /**
   * Login to the gateway
   */
  async login(token: string): Promise<string> {
    if (!token || typeof token !== 'string') {
      throw new Error(
        'Geçerli bir bot token\'ı sağlanmalıdır. Örnek: client.login(process.env.BOT_TOKEN)'
      );
    }

    this.token = token.replace(/^Bot\s+/i, '');
    this.rest.setToken(this.token);
    this._loginState = 'connecting';
    this._reconnectAttempts = 0;

    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timeout);
        this.removeListener('ready', onReady);
        this.removeListener('error', onError);
        this.removeListener('gatewayClose', onGatewayClose);
      };

      const timeout = setTimeout(() => {
        cleanup();
        this._loginState = 'idle';
        reject(new Error(
          'Gateway\'e bağlanılamadı: 30 saniye içinde READY event\'i alınamadı. ' +
          'Olası sebepler: gateway sunucusu erişilemez, token geçersiz veya ağ sorunu.'
        ));
      }, 30000);

      const onReady = () => {
        cleanup();
        this._loginState = 'ready';
        this._reconnectAttempts = 0;
        resolve(this.token);
      };

      const onError = (error: Error) => {
        cleanup();
        this._loginState = 'idle';
        reject(error);
      };

      const onGatewayClose = (code: number, reason: string) => {
        const info = Client.CLOSE_CODES[code];
        if (info && !info.reconnectable) {
          cleanup();
          this._loginState = 'idle';
          reject(new Error(`Gateway bağlantısı reddedildi [${code}]: ${info.message}${reason ? ' - ' + reason : ''}`));
        }
        // Reconnectable codes: login promise stays alive, connect() will retry
      };

      this.once('ready', onReady);
      this.once('error', onError);
      this.on('gatewayClose', onGatewayClose);

      this.connect();
    });
  }

  /**
   * Connect to the gateway
   */
  private connect(): void {
    this.cleanup();
    const ws = new WebSocket(this.gatewayUrl);
    this.ws = ws;
    
    ws.on('open', () => {
      if (this.ws !== ws) return;
      this.emit('debug', 'WebSocket bağlantısı açıldı');
      this._reconnectAttempts = 0;
    });
    
    ws.on('message', (data) => {
      if (this.ws !== ws) return;
      this.handleMessage(data.toString());
    });
    
    ws.on('close', (code, reason) => {
      if (this.ws !== ws) return;
      const reasonStr = reason?.toString() || '';
      const info = Client.CLOSE_CODES[code];
      
      if (info) {
        this.emit('debug', `Gateway bağlantısı kapandı [${code}]: ${info.message}${reasonStr ? ' - ' + reasonStr : ''}`);
      } else {
        this.emit('debug', `WebSocket kapandı: ${code} - ${reasonStr}`);
      }
      
      // Emit gatewayClose so login() can handle non-reconnectable codes
      this.emit('gatewayClose', code, reasonStr);

      // A listener may have destroyed the client or started a new login.
      if (this.ws !== ws) return;
      const reconnectRequested = this.reconnectRequested;
      this.cleanup();

      // Non-reconnectable codes: don't retry
      if (info && !info.reconnectable) {
        this.emit('debug', `Kod ${code} yeniden bağlanılamaz, bağlantı sonlandırılıyor.`);
        return;
      }

      // OP 7 can also end with a normal close handshake.
      if (code === 1000 && !reconnectRequested) {
        return;
      }

      // Reconnectable: retry with backoff
      this._reconnectAttempts++;
      if (this._reconnectAttempts > this._maxReconnectAttempts) {
        this.emit('debug', `Maksimum yeniden bağlanma denemesi aşıldı (${this._maxReconnectAttempts})`);
        this.emit('error', new Error(
          `Gateway bağlantısı ${this._maxReconnectAttempts} denemeden sonra kurulamadı. Son kapanma kodu: ${code}`
        ));
        return;
      }

      const delay = Math.min(1000 * Math.pow(2, this._reconnectAttempts - 1), 30000);
      this.reconnectTimer = setTimeout(() => this.connect(), delay);
      this.emit('debug', `Yeniden bağlanılıyor (deneme ${this._reconnectAttempts}/${this._maxReconnectAttempts}), ${delay}ms sonra...`);
    });
    
    ws.on('error', (error) => {
      if (this.ws !== ws) return;
      this.emit('debug', `WebSocket hatası: ${error.message}`);
      this.emit('error', error);
    });
  }

  /**
   * Handle incoming gateway message
   */
  private handleMessage(data: string): void {
    // Handle multiple messages in one frame
    const messages = data.split('\n').filter(m => m.trim());
    
    for (const msg of messages) {
      try {
        const payload: GatewayPayload = JSON.parse(msg);
        this.handlePayload(payload);
      } catch (e) {
        this.emit('debug', `Failed to parse message: ${msg}`);
      }
    }
  }

  /**
   * Handle gateway payload
   */
  private handlePayload(payload: GatewayPayload): void {
    if (payload.s) {
      this.sequence = payload.s;
    }

    switch (payload.op) {
      case GatewayOpcodes.Hello:
        this.handleHello(payload.d);
        break;
        
      case GatewayOpcodes.Dispatch:
        this.handleDispatch(payload.t!, payload.d);
        break;
        
      case GatewayOpcodes.HeartbeatAck:
        if (this._lastHeartbeatSent > 0) {
          this.ping = Date.now() - this._lastHeartbeatSent;
        }
        this.emit('debug', `Heartbeat acknowledged (ping: ${this.ping}ms)`);
        break;
        
      case GatewayOpcodes.InvalidSession:
        this.emit('debug', 'Geçersiz oturum, yeniden kimlik doğrulanıyor...');
        // InvalidSession may carry error data from sendError()
        if (payload.d && typeof payload.d === 'object' && payload.d.code && payload.d.message) {
          this.emit('debug', `Sunucu hatası [${payload.d.code}]: ${payload.d.message}`);
          const info = Client.CLOSE_CODES[payload.d.code];
          if (info && !info.reconnectable) {
            this.emit('error', new Error(`Gateway hatası [${payload.d.code}]: ${info.message}`));
            return;
          }
        }
        setTimeout(() => this.identify(), 5000);
        break;
        
      case GatewayOpcodes.Reconnect:
        if (this.reconnectRequested) break;
        this.reconnectRequested = true;
        // Only the close handler schedules the next connection.
        this.ws?.close();
        this.emit('debug', 'Reconnect requested');
        break;
    }
  }

  /**
   * Handle Hello payload
   */
  private handleHello(data: { heartbeat_interval: number }): void {
    this.emit('debug', `Received Hello, heartbeat interval: ${data.heartbeat_interval}ms`);
    this.startHeartbeat(data.heartbeat_interval);
    this.identify();
  }

  /**
   * Handle Dispatch events
   */
  private handleDispatch(eventType: string, data: any): void {
    this.emit('debug', `Dispatch: ${eventType}`);
    
    switch (eventType) {
      case 'READY':
        this.handleReady(data);
        break;
        
      case 'GUILD_CREATE':
        this.handleGuildCreate(data);
        break;
        
      case 'GUILD_UPDATE':
        this.handleGuildUpdate(data);
        break;
        
      case 'GUILD_DELETE':
        this.handleGuildDelete(data);
        break;
        
      case 'MESSAGE_CREATE':
        this.handleMessageCreate(data);
        break;
        
      case 'MESSAGE_UPDATE':
        this.emit('messageUpdate', data);
        break;
        
      case 'MESSAGE_DELETE':
        this.emit('messageDelete', data);
        break;
        
      case 'MESSAGE_DELETE_BULK':
        this.emit('messageDeleteBulk', data);
        break;
        
      case 'MESSAGE_REACTION_ADD':
        this.emit('messageReactionAdd', data);
        break;
        
      case 'MESSAGE_REACTION_REMOVE':
        this.emit('messageReactionRemove', data);
        break;
        
      case 'CHANNEL_CREATE': {
        // Update guild channel cache
        const guildId = data.guild_id;
        const channelId = data.id || data.channel_id;
        if (guildId && channelId) {
          const guild = this.guilds.get(guildId);
          if (guild) {
            guild.channels.set(channelId, data);
          }
        }
        this.emit('channelCreate', data);
        break;
      }
        
      case 'CHANNEL_UPDATE': {
        const guildId = data.guild_id;
        const channelId = data.id || data.channel_id;
        if (guildId && channelId) {
          const guild = this.guilds.get(guildId);
          if (guild) {
            guild.channels.set(channelId, data);
          }
        }
        this.emit('channelUpdate', data);
        break;
      }
        
      case 'CHANNEL_DELETE': {
        const guildId = data.guild_id;
        const channelId = data.id || data.channel_id;
        if (guildId && channelId) {
          const guild = this.guilds.get(guildId);
          if (guild) {
            guild.channels.delete(channelId);
          }
        }
        this.emit('channelDelete', data);
        break;
      }
        
      case 'GUILD_MEMBER_ADD': {
        const guild = this.guilds.get(String(data.guild_id));
        if (guild && data.user) {
          const member = guild._addMember(data);
          this.emit('guildMemberAdd', member);
        } else {
          this.emit('guildMemberAdd', data);
        }
        break;
      }
        
      case 'GUILD_MEMBER_UPDATE': {
        const guild = this.guilds.get(String(data.guild_id));
        const rawUserId = data.user?.id || data.user_id;
        if (guild && rawUserId) {
          const existing = guild.members.get(String(rawUserId));
          if (existing) {
            existing._patch(data);
            this.emit('guildMemberUpdate', existing);
          } else {
            this.emit('guildMemberUpdate', data);
          }
        } else {
          this.emit('guildMemberUpdate', data);
        }
        break;
      }
        
      case 'GUILD_MEMBER_REMOVE': {
        const guild = this.guilds.get(String(data.guild_id));
        const rawUserId = data.user?.id || data.user_id;
        if (guild && rawUserId) {
          const userId = String(rawUserId);
          const member = guild.members.get(userId);
          guild.members.delete(userId);
          this.emit('guildMemberRemove', member || data);
        } else {
          this.emit('guildMemberRemove', data);
        }
        break;
      }
        
      case 'GUILD_ROLE_CREATE':
        this.emit('roleCreate', data);
        break;
        
      case 'GUILD_ROLE_UPDATE':
        this.emit('roleUpdate', data);
        break;
        
      case 'GUILD_ROLE_DELETE':
        this.emit('roleDelete', data);
        break;
        
      case 'GUILD_BAN_ADD':
        this.emit('guildBanAdd', data);
        break;
        
      case 'GUILD_BAN_REMOVE':
        this.emit('guildBanRemove', data);
        break;
        
      case 'INVITE_CREATE':
        this.emit('inviteCreate', data);
        break;
        
      case 'INVITE_DELETE':
        this.emit('inviteDelete', data);
        break;
        
      case 'CHANNEL_PINS_UPDATE':
        this.emit('channelPinsUpdate', data);
        break;
        
      case 'TYPING_START':
        this.emit('typingStart', data);
        break;
        
      case 'PRESENCE_UPDATE': {
        // update guild onlineCount based on status change
        const guildId = data.guild_id;
        const status = data.status;
        if (guildId) {
          const guild = this.guilds.get(String(guildId));
          if (guild) {
            if (status === 'offline') {
              guild.onlineCount = Math.max(0, guild.onlineCount - 1);
            } else if (status === 'online' || status === 'idle' || status === 'dnd') {
              guild.onlineCount++;
            }
          }
        }
        this.emit('presenceUpdate', data);
        break;
      }
        
      case 'INTERACTION_CREATE':
        this.handleInteractionCreate(data);
        break;
        
      case 'VOICE_STATE_UPDATE':
        this.handleVoiceStateUpdate(data);
        break;
        
      case 'VOICE_SERVER_UPDATE':
        this.handleVoiceServerUpdate(data);
        break;
        
      default:
        // Emit raw event for unhandled types
        this.emit('raw', { t: eventType, d: data });
    }
  }

  /**
   * Handle Ready event
   */
  private handleReady(data: ReadyEventData): void {
    this.sessionId = data.session_id;
    this.user = new User(data.user);
    // Handle both string and number application IDs
    this.applicationId = data.application?.id ? String(data.application.id) : null;
    if (this.applicationId) {
      this.rest.setApplicationId(this.applicationId);
    }
    
    // Initialize application object with commands manager
    this.application = {
      id: this.applicationId,
      commands: new ApplicationCommandManager(this.rest),
    };
    
    // Cache guilds (as unavailable initially)
    if (data.guilds) {
      for (const guild of data.guilds) {
        this.guilds.set(String(guild.id), new Guild(this, guild));
      }
    }
    
    // Setup voice adapters for each guild
    this.setupVoiceAdapters();
    
    this.emit('debug', `Bot ready! User: ${this.user.username} (${this.user.id}), App: ${this.applicationId}`);
    this.emit('ready', this);

    // Signal shard manager that this shard is ready (if running as a shard)
    if (process.send) {
      process.send({ _ready: true });
    }
  }

  /**
   * Setup voice adapters for all guilds
   */
  private setupVoiceAdapters(): void {
    for (const [guildId] of this.guilds) {
      this.createVoiceAdapter(guildId);
    }
  }

  /**
   * Create a voice adapter for a guild
   */
  private createVoiceAdapter(guildId: string): void {
    if (this.voice.adapters.has(guildId)) return;
    const adapter: VoiceAdapterCreator = (methods) => {
      // A guild has one active connection per client.
      this.voiceDestroyHandlers.get(guildId)?.();
      this.voiceDestroyHandlers.set(guildId, methods.destroy);
      // Store handlers for this guild
      this.voiceStateHandlers.set(guildId, methods.onVoiceStateUpdate);
      this.voiceServerHandlers.set(guildId, methods.onVoiceServerUpdate);
      
      return {
        sendPayload: (payload) => {
          if (this.ws?.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify(payload));
            return true;
          }
          return false;
        },
        destroy: () => {
          if (this.voiceDestroyHandlers.get(guildId) !== methods.destroy) return;
          this.voiceDestroyHandlers.delete(guildId);
          this.voiceStateHandlers.delete(guildId);
          this.voiceServerHandlers.delete(guildId);
        }
      };
    };
    
    this.voice.adapters.set(guildId, adapter);
  }

  /**
   * Handle Guild Create event
   */
  private handleGuildCreate(data: APIGuild): void {
    let guild = this.guilds.get(data.id);
    
    if (guild) {
      guild._patch(data);
    } else {
      guild = new Guild(this, data);
      this.guilds.set(data.id, guild);
      this.createVoiceAdapter(data.id);
    }
    
    this.emit('guildCreate', guild);
  }

  /**
   * Handle Guild Update event
   */
  private handleGuildUpdate(data: APIGuild): void {
    const guild = this.guilds.get(data.id);
    if (guild) {
      guild._patch(data);
      this.emit('guildUpdate', guild);
    }
  }

  /**
   * Handle Guild Delete event
   */
  private handleGuildDelete(data: { id: string }): void {
    const guild = this.guilds.get(data.id);
    if (guild) {
      this.guilds.delete(data.id);
      this.voiceDestroyHandlers.get(data.id)?.();
      this.voice.adapters.delete(data.id);
      this.emit('guildDelete', guild);
    }
  }

  /**
   * Handle Message Create event
   */
  private handleMessageCreate(data: APIMessage): void {
    // Backend sends user_id separately, map it to author.id for compatibility
    if (data.user_id && data.author && !data.author.id) {
      (data.author as any).id = data.user_id;
    }
    
    // Cache the author
    if (data.author) {
      const user = new User(data.author);
      this.users.set(user.id, user);
      // Also cache in REST for mention resolution
      this.rest.cacheUser(data.author);
    }
    
    const message = new Message(this, data);

    // Mark message as from bot if author ID matches the bot's own user ID
    if (this.user && String(message.author.id) === String(this.user.id)) {
      (message.author as any).bot = true;
    }

    // Resolve guild member if in a guild
    if (message.guildId) {
      const guild = this.guilds.get(message.guildId);
      const memberData = (data as any).member;
      if (memberData && guild) {
        // Gateway sent member data with the message — cache it
        // _addMember preserves voice state from existing cache automatically
        memberData.user = data.author;
        const member = guild._addMember(memberData);
        message.member = member;
      } else if (memberData) {
        // No guild in cache but member data exists
        memberData.user = data.author;
        const resolvedGuild = { id: message.guildId, ownerId: null, members: new Collection(), channels: new Collection() } as any;
        message.member = new (require('./structures/GuildMember').GuildMember)(this, resolvedGuild, memberData);
      } else if (guild) {
        // No member data from gateway — use cached member (may have voice state from VOICE_STATE_UPDATE)
        const cached = guild.members?.get(String(message.author.id));
        if (cached) {
          message.member = cached;
        }
      }
    }

    this.emit('messageCreate', message);
  }

  /**
   * Handle Interaction Create event
   */
  private handleInteractionCreate(data: APIInteraction): void {
    if (process.env.DEBUG_CLIENT) {
      console.log('[DEBUG] handleInteractionCreate called with:', JSON.stringify(data, null, 2));
    }
    
    try {
      // Cache the user
      const userData = data.member?.user || data.user;
      if (userData) {
        const user = new User(userData);
        this.users.set(user.id, user);
        this.rest.cacheUser(userData);
      }
      
      const interaction = createInteraction(this, data);
      if (process.env.DEBUG_CLIENT) {
        console.log('[DEBUG] Created interaction type:', interaction.constructor.name, 'customId:', (interaction as any).customId);
      }
      this.emit('interactionCreate', interaction);
    } catch (err) {
      console.error('[ERROR] handleInteractionCreate crashed:', err);
    }
  }

  /**
   * Handle Voice State Update event
   */
  private handleVoiceStateUpdate(data: any): void {
    const guildId = data.guild_id;
    const userId = data.user_id;
    
    // Update member voice state in cache
    if (guildId && userId) {
      const guild = this.guilds.get(String(guildId));
      if (guild) {
        const userIdStr = String(userId);
        let member = guild.members.get(userIdStr);
        
        if (!member && data.user) {
          // Member not in cache yet — create a minimal entry from voice state data
          member = guild._addMember({
            user: data.user,
            roles: [],
            joined_at: new Date().toISOString(),
          });
        }
        
        if (member) {
          member.voice = {
            channelId: data.channel_id ?? undefined,
            selfMute: data.self_mute ?? false,
            selfDeaf: data.self_deaf ?? false,
          };
        }
      }
    }
    
    // Forward to voice adapter if exists
    const handler = this.voiceStateHandlers.get(String(guildId));
    if (handler && this.user && String(userId) === String(this.user.id)) {
      handler(data);
    }
    
    this.emit('voiceStateUpdate', data);
  }

  /**
   * Handle Voice Server Update event
   */
  private handleVoiceServerUpdate(data: APIVoiceServerUpdate): void {
    const guildId = data.guild_id;
    
    // Forward to voice adapter if exists
    const handler = this.voiceServerHandlers.get(String(guildId));
    if (handler) {
      handler({
        token: data.token,
        endpoint: data.endpoint,
        room: data.room
      });
    }
    
    this.emit('voiceServerUpdate', data);
  }

  /**
   * Send Identify payload
   */
  private identify(): void {
    const payload: GatewayPayload = {
      op: GatewayOpcodes.Identify,
      d: {
        token: `Bot ${this.token}`,
        intents: this.getIntentsValue(),
        shard: this.options.shards || [0, 1]
      }
    };
    
    this.send(payload);
  }

  /**
   * Start heartbeat
   */
  private startHeartbeat(interval: number): void {
    this.heartbeatInterval = setInterval(() => {
      this._lastHeartbeatSent = Date.now();
      this.send({
        op: GatewayOpcodes.Heartbeat,
        d: this.sequence
      });
    }, interval);
  }

  /**
   * Send payload to gateway
   */
  private send(payload: GatewayPayload): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  /**
   * Cleanup on disconnect
   */
  private cleanup(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
    this.reconnectRequested = false;
    const ws = this.ws;
    this.ws = null;
    if (ws && ws.readyState !== WebSocket.CLOSED) ws.close(1000);
  }

  /**
   * Destroy the client
   */
  destroy(): void {
    for (const destroy of [...this.voiceDestroyHandlers.values()]) destroy();
    this.voiceDestroyHandlers.clear();
    this.voiceStateHandlers.clear();
    this.voiceServerHandlers.clear();
    this.voice.adapters.clear();
    this._loginState = 'idle';
    this.cleanup();
    this.removeAllListeners();
  }
}

// Re-export for convenience
export { GatewayIntentBits };
