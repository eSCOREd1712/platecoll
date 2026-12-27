import {
  Injectable,
  NotFoundException,
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { UserEntity } from './entities/user.entity';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(UserEntity)
    private readonly usersRepo: Repository<UserEntity>,
  ) {}

  async findAll(): Promise<Omit<UserEntity, 'passwordHash'>[]> {
    const users = await this.usersRepo.find({ order: { id: 'ASC' } });
    return users.map(({ passwordHash: _, ...user }) => user);
  }

  async findOne(id: number): Promise<Omit<UserEntity, 'passwordHash'> | null> {
    const user = await this.usersRepo.findOne({ where: { id } });
    if (!user) return null;
    const { passwordHash: _, ...result } = user;
    return result;
  }

  async findByLogin(login: string): Promise<UserEntity | null> {
    return this.usersRepo.findOne({ where: { login } });
  }

  /** Поиск по e-mail (регистрация/вход/resend — задача 07). */
  async findByEmail(email: string): Promise<UserEntity | null> {
    return this.usersRepo.findOne({ where: { email } });
  }

  /**
   * Регистрация с email (задача 07): user создаётся с emailVerified=false.
   * Уникальность логина и email проверяется до записи (как в create()).
   * Возвращает полную сущность (нужна auth для токена активации).
   */
  async createRegistered(input: {
    login: string;
    email: string;
    password: string;
  }): Promise<UserEntity> {
    const byLogin = await this.usersRepo.findOne({ where: { login: input.login } });
    if (byLogin) {
      throw new ConflictException(`Пользователь "${input.login}" уже существует`);
    }
    const byEmail = await this.usersRepo.findOne({ where: { email: input.email } });
    if (byEmail) {
      throw new ConflictException('Пользователь с таким email уже зарегистрирован');
    }

    const passwordHash = await bcrypt.hash(input.password, 10);
    const user = this.usersRepo.create({
      login: input.login,
      email: input.email,
      passwordHash,
      role: 'user',
      emailVerified: false,
    });
    return this.usersRepo.save(user);
  }

  /** Отметить email подтверждённым (после успешной активации). */
  async setEmailVerified(userId: number): Promise<void> {
    await this.usersRepo.update(userId, { emailVerified: true });
  }

  /**
   * Публичный профиль (задача 07, GET /api/users/:id): БЕЗ email и пароля.
   * null, если пользователь не найден.
   */
  async findPublicProfile(
    id: number,
  ): Promise<{
    id: number;
    login: string;
    avatarFileId: number | null;
    about: string | null;
    createdAt: Date;
  } | null> {
    const user = await this.usersRepo.findOne({ where: { id } });
    if (!user) return null;
    return {
      id: user.id,
      login: user.login,
      avatarFileId: user.avatarFileId,
      about: user.about,
      createdAt: user.createdAt,
    };
  }

  async create(dto: CreateUserDto): Promise<Omit<UserEntity, 'passwordHash'>> {
    const exists = await this.usersRepo.findOne({ where: { login: dto.login } });
    if (exists) {
      throw new ConflictException(`Пользователь "${dto.login}" уже существует`);
    }

    const passwordHash = await bcrypt.hash(dto.password, 10);
    const user = this.usersRepo.create({
      login: dto.login,
      passwordHash,
      role: dto.role ?? 'user',
    });
    await this.usersRepo.save(user);

    const { passwordHash: _, ...result } = user;
    return result;
  }

  async update(id: number, dto: UpdateUserDto): Promise<Omit<UserEntity, 'passwordHash'> | null> {
    const user = await this.usersRepo.findOne({ where: { id } });
    if (!user) {
      throw new NotFoundException(`Пользователь #${id} не найден`);
    }

    // Cannot change own role
    if (dto.role && dto.role !== user.role) {
      user.role = dto.role;
    }
    if (dto.login) {
      const alreadyExists = await this.usersRepo.findOne({ where: { login: dto.login } });
      if (alreadyExists && alreadyExists.id !== id) {
        throw new ConflictException(`Пользователь "${dto.login}" уже существует`);
      }
      user.login = dto.login;
    }
    if (dto.password) {
      user.passwordHash = await bcrypt.hash(dto.password, 10);
    }

    await this.usersRepo.save(user);
    const { passwordHash: _, ...result } = user;
    return result;
  }

  async remove(id: number): Promise<void> {
    const result = await this.usersRepo.delete(id);
    if (result.affected === 0) {
      throw new NotFoundException(`Пользователь #${id} не найден`);
    }
  }

  async count(): Promise<{ total: number; adminCount: number }> {
    const total = await this.usersRepo.count();
    const adminCount = await this.usersRepo.count({ where: { role: 'admin' } });
    return { total, adminCount };
  }

  /** Find user by login for JWT validation */
  async validateByLogin(login: string): Promise<UserEntity | null> {
    return this.usersRepo.findOne({ where: { login } });
  }

  /** Change password for a user by ID */
  async changePassword(id: number, currentPassword: string, newPassword: string): Promise<void> {
    const user = await this.usersRepo.findOne({ where: { id } });
    if (!user) {
      throw new NotFoundException(`Пользователь #${id} не найден`);
    }
    const isValid = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!isValid) {
      throw new UnauthorizedException('Неверный текущий пароль');
    }
    await this.usersRepo.update(id, { passwordHash: await bcrypt.hash(newPassword, 10) });
  }
}
